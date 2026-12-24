import { describe, expect, test } from "bun:test";
import { bad, body, json } from "../src/http";
import { registerChatRoutes, type OnRoute, type Route } from "../src/routes/chat";

/** server.ts'teki on() ile aynı regex üretimi; yakalanan route'ları sırayla gezmek için. */
function makeRouter() {
  const routes: [string, RegExp, Route, string][] = [];
  const on: OnRoute = (method, path, h) => {
    routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h, path]);
    return routes.length;
  };
  async function call(method: string, path: string, payload?: unknown) {
    const url = new URL("http://127.0.0.1:4096" + path);
    const req = new Request(url, {
      method,
      headers: payload !== undefined ? { "content-type": "application/json" } : undefined,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    for (const [m, re, h] of routes) {
      if (m !== method) continue;
      const match = url.pathname.match(re);
      if (!match) continue;
      return h(req, url, match.slice(1).map(decodeURIComponent));
    }
    return new Response("bulunamadı", { status: 404 });
  }
  return { routes, on, call };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

function setup(mode: "ok" | "throw" | "wait-abort" = "ok") {
  const { routes, on, call } = makeRouter();
  const c = {
    changed: 0,
    snapshots: [] as string[],
    emitted: [] as { ev: string; data: unknown }[],
    speakStart: [] as string[],
    speakEvent: [] as { session: string; ev: string; data: unknown }[],
    speakEnd: [] as string[],
    runCalls: [] as any[],
    sseCalls: 0,
    sseOpts: null as any,
    streamPromise: null as Promise<void> | null,
    abortSignals: [] as AbortSignal[],
  };
  const running = new Map<string, AbortController>();
  const sessions: any = {
    running,
    get: (id: string) => (id === "s1" || id === "s2" ? { id } : null),
    changed: () => void c.changed++,
    snapshot: async (id: string) => {
      c.snapshots.push(id);
      if (id === "s2") throw new Error("snapshot hatası");
    },
  };
  const chatDeps = { marker: "deps" } as any;

  const runChat = (async (d: any, req: any, emit: (ev: string, data: unknown) => void, signal: AbortSignal) => {
    c.runCalls.push({ d, req, signal });
    c.abortSignals.push(signal);
    if (mode === "throw") throw new Error("model yok");
    if (mode === "wait-abort") {
      return new Promise<void>((_res, rej) => {
        signal.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
      });
    }
    emit("token", { text: "mer" });
    emit("token", { text: "haba" });
    emit("done", { reason: "stop" });
  }) as any;

  registerChatRoutes(on, {
    sessions,
    chatDeps,
    runChat,
    sse: ((run: any, opts: any) => {
      c.sseCalls++;
      c.sseOpts = opts;
      const emit = (ev: string, data: unknown) => void c.emitted.push({ ev, data });
      c.streamPromise = run(emit);
      return new Response("sse", { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as any,
    chatSpeakStart: (id: string) => void c.speakStart.push(id),
    chatSpeakEvent: (session: string, ev: string, data: unknown) => void c.speakEvent.push({ session, ev, data }),
    chatSpeakEnd: (id: string) => void c.speakEnd.push(id),
    json,
    bad,
    body,
  });
  return { routes, call, c, sessions, chatDeps };
}

describe("chat route modülü — kayıt ve akış regresyonu", () => {
  test("2 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes } = setup();
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["POST /chat/stream", "POST /chat/stop"]);
  });

  test("/chat/stream doğrulama hataları: eksik alan 400, bilinmeyen oturum 404, çalışan oturum 409", async () => {
    const { call, c, sessions } = setup();

    const missing = await call("POST", "/chat/stream", { session: "s1" });
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toBe("session ve text gerekli");

    const noSession = await call("POST", "/chat/stream", { session: "yok", text: "selam" });
    expect(noSession.status).toBe(404);
    expect((await noSession.json()).error).toBe("Oturum yok");

    sessions.running.set("s1", new AbortController());
    const busy = await call("POST", "/chat/stream", { session: "s1", text: "selam" });
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toBe("Bu oturumda zaten çalışan bir istek var");
    expect(c.sseCalls).toBe(0);
  });

  test("/chat/stream başarı yolu: SSE, runChat argümanları, emit+chatSpeakEvent, snapshot ve temizlik", async () => {
    const { call, c, sessions, chatDeps } = setup("ok");
    const res = await call("POST", "/chat/stream", { session: "s1", text: "selam", capture: true, origin: "voice", reasoning: true });
    expect(res.status).toBe(200);
    expect(c.sseCalls).toBe(1);
    expect(c.sseOpts?.persistent).toBeUndefined();
    expect(c.sseOpts?.onClose).toBeTypeOf("function");
    expect(c.speakStart).toEqual(["s1"]);
    expect(c.changed).toBeGreaterThanOrEqual(1);

    const call0 = c.runCalls[0];
    expect(call0.d).toBe(chatDeps);
    expect(call0.req).toEqual({ session: "s1", text: "selam", capture: true, origin: "voice", reasoning: true });
    expect(call0.signal).toBeInstanceOf(AbortSignal);
    expect(call0.signal.aborted).toBe(false);

    await c.streamPromise;
    await tick();
    // olaylar hem SSE'ye hem chatSpeakEvent'e aynen gider
    expect(c.emitted).toEqual([
      { ev: "token", data: { text: "mer" } },
      { ev: "token", data: { text: "haba" } },
      { ev: "done", data: { reason: "stop" } },
    ]);
    expect(c.speakEvent).toEqual([
      { session: "s1", ev: "token", data: { text: "mer" } },
      { session: "s1", ev: "token", data: { text: "haba" } },
      { session: "s1", ev: "done", data: { reason: "stop" } },
    ]);
    // temizlik
    expect(c.speakEnd).toEqual(["s1"]);
    expect(sessions.running.has("s1")).toBe(false);
    expect(c.snapshots).toEqual(["s1"]);
    expect(c.changed).toBeGreaterThanOrEqual(2);
  });

  test("/chat/stream: origin/capture varsayılanları ve snapshot hatası akışı bozmaz", async () => {
    const { call, c, sessions } = setup("ok");
    const prevError = console.error;
    const logged: string[] = [];
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    try {
      const res = await call("POST", "/chat/stream", { session: "s2", text: "selam" });
      expect(res.status).toBe(200);
      expect(c.runCalls[0].req).toEqual({ session: "s2", text: "selam", capture: false, origin: undefined, reasoning: undefined });
      await c.streamPromise;
      await tick();
      expect(logged.some((l) => l.includes("snapshot hatası"))).toBe(true);
      expect(sessions.running.has("s2")).toBe(false);
      expect(c.speakEnd).toEqual(["s2"]);
    } finally {
      console.error = prevError;
    }
  });

  test("/chat/stream hata yolu: runChat reddetse de temizlik (running, snapshot, speakEnd) yapılır", async () => {
    const { call, c, sessions } = setup("throw");
    const res = await call("POST", "/chat/stream", { session: "s1", text: "selam" });
    expect(res.status).toBe(200);
    // gerçek sse() bu reddi yakalayıp error/done olayına çevirir
    await expect(c.streamPromise!).rejects.toThrow("model yok");
    await tick();
    expect(sessions.running.has("s1")).toBe(false);
    expect(c.speakEnd).toEqual(["s1"]);
    expect(c.snapshots).toEqual(["s1"]);
  });

  test("/chat/stop: çalışan oturumu abort eder, yoksa stopped:false; onClose da abort eder", async () => {
    const { call, c, sessions } = setup("wait-abort");

    const stopMissing = await call("POST", "/chat/stop", {});
    expect(await stopMissing.json()).toEqual({ stopped: false });

    await call("POST", "/chat/stream", { session: "s1", text: "uzun" });
    c.streamPromise!.catch(() => {});
    const ctrl = sessions.running.get("s1");
    expect(ctrl).toBeInstanceOf(AbortController);
    expect(ctrl.signal.aborted).toBe(false);

    const stop = await call("POST", "/chat/stop", { session: "s1" });
    expect(await stop.json()).toEqual({ stopped: true });
    expect(ctrl.signal.aborted).toBe(true);
    await tick();
    expect(sessions.running.has("s1")).toBe(false);
    expect(c.speakEnd).toEqual(["s1"]);

    // onClose (istemci kopması) doğrudan abort eder
    await call("POST", "/chat/stream", { session: "s1", text: "uzun2" });
    c.streamPromise!.catch(() => {});
    const ctrl2 = sessions.running.get("s1");
    c.sseOpts.onClose();
    expect(ctrl2.signal.aborted).toBe(true);
    await tick();
    expect(sessions.running.has("s1")).toBe(false);
  });
});
