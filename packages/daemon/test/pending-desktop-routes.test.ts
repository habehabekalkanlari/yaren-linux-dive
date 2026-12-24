import { describe, expect, test } from "bun:test";
import { bad, body, json } from "../src/http";
import type { PressService } from "../src/press";
import type { TaskService } from "../src/task";
import type { TypeService } from "../src/type";
import { registerPendingRoutes, type OnRoute, type Route } from "../src/routes/pending";
import { registerDesktopRoutes } from "../src/routes/desktop";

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

describe("pending route modülü — kayıt ve temel akış", () => {
  test("6 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes, on } = makeRouter();
    registerPendingRoutes(on, {
      taskService: {} as TaskService,
      pressService: {} as PressService,
      typeService: {} as TypeService,
      presentTaskStep: () => {},
      sayOut: () => {},
      json,
      body,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "GET /task/pending",
      "POST /task/cancel",
      "GET /press/pending",
      "POST /press/cancel",
      "GET /type/pending",
      "POST /type/cancel",
    ]);
  });

  test("pending sayıları ve cancel akışları; task cancel IO enjeksiyonu korunur", async () => {
    const { on, call } = makeRouter();
    const steps: { session: string | null; text: string; kind?: string }[] = [];
    const spoken: string[] = [];
    const seen: { task?: { session: string | null }; ioSession?: string | null; press?: string | null; type?: string | null } = {};

    const taskService = {
      pendingCount: () => 2,
      cancel: (session: string | null, io?: { session: string | null; step?: (t: string, k?: string, s?: string | null) => void; speak?: (t: string) => void }) => {
        seen.task = { session };
        seen.ioSession = io?.session;
        io?.step?.("adım metni", "info", "s2");
        io?.speak?.("iptal edildi");
        return session === "s1";
      },
    } as unknown as TaskService;
    const pressService = {
      pendingCount: () => 1,
      cancel: (session: string | null) => {
        seen.press = session;
        return true;
      },
    } as unknown as PressService;
    const typeService = {
      pendingCount: () => 0,
      cancel: (session: string | null) => {
        seen.type = session;
        return false;
      },
    } as unknown as TypeService;

    registerPendingRoutes(on, {
      taskService,
      pressService,
      typeService,
      presentTaskStep: (session, text, kind) => void steps.push({ session, text, kind }),
      sayOut: (t) => void spoken.push(t),
      json,
      body,
    });

    expect((await (await call("GET", "/task/pending")).json()).pending).toBe(2);
    expect((await (await call("GET", "/press/pending")).json()).pending).toBe(1);
    expect((await (await call("GET", "/type/pending")).json()).pending).toBe(0);

    const cancelled = await call("POST", "/task/cancel", { session: "s1" });
    expect(await cancelled.json()).toEqual({ cancelled: true });
    expect(seen.task).toEqual({ session: "s1" });
    expect(seen.ioSession).toBe("s1");
    expect(steps).toEqual([{ session: "s2", text: "adım metni", kind: "info" }]);
    expect(spoken).toEqual(["iptal edildi"]);

    // oturum yoksa null olarak geçilir
    const noSession = await call("POST", "/task/cancel", {});
    expect(await noSession.json()).toEqual({ cancelled: false });
    expect(seen.task).toEqual({ session: null });

    expect(await (await call("POST", "/press/cancel", { session: "s1" })).json()).toEqual({ cancelled: true });
    expect(seen.press).toBe("s1");
    expect(await (await call("POST", "/type/cancel", { session: "s9" })).json()).toEqual({ cancelled: false });
    expect(seen.type).toBe("s9");
  });
});

describe("desktop route modülü — kayıt ve temel akış", () => {
  test("5 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes, on } = makeRouter();
    registerDesktopRoutes(on, {
      captureScreen: (async () => ({ ok: true })) as any,
      sniffContext: (async () => ({})) as any,
      activeWindow: (async () => ({})) as any,
      rememberForeignWindow: (async () => {}) as any,
      screenScale: (async () => 1) as any,
      readScreenGeometry: (async () => ({})) as any,
      captureMaxEdge: () => 1280,
      json,
      body,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "POST /screen/capture",
      "GET /context/sniff",
      "GET /window/active",
      "POST /window/remember",
      "GET /screen/info",
    ]);
  });

  test("screen/capture maxEdge enjeksiyonu, hata 503; sniff/window/screen-info akışı", async () => {
    const { on, call } = makeRouter();
    const captured: any[] = [];
    let remembered = 0;
    const captureScreen = (async (opts: any) => {
      captured.push(opts);
      return opts.maxEdge === 999 ? { ok: false, error: "yok" } : { ok: true, base64: "x", maxEdge: opts.maxEdge };
    }) as any;

    registerDesktopRoutes(on, {
      captureScreen,
      sniffContext: (async () => ({ windowTitle: "Pencere", pid: 42 })) as any,
      activeWindow: (async () => ({ ok: true, title: "Aktif", pid: 42 })) as any,
      rememberForeignWindow: (async () => void remembered++) as any,
      screenScale: (async () => 1.25) as any,
      readScreenGeometry: (async () => ({ ok: true, width: 1600, height: 900 })) as any,
      captureMaxEdge: () => 1280,
      json,
      body,
    });

    // maxEdge verilmezse ayar değeri (1280) kullanılır
    const ok1 = await call("POST", "/screen/capture", {});
    expect(ok1.status).toBe(200);
    expect(captured.at(-1)).toEqual({ maxEdge: 1280 });
    expect((await ok1.json()).maxEdge).toBe(1280);

    // gövdedeki maxEdge ayarı ezer
    expect((await call("POST", "/screen/capture", { maxEdge: 640 })).status).toBe(200);
    expect(captured.at(-1)).toEqual({ maxEdge: 640 });

    // başarısız yakalama 503 döner
    expect((await call("POST", "/screen/capture", { maxEdge: 999 })).status).toBe(503);

    expect(await (await call("GET", "/context/sniff")).json()).toEqual({ windowTitle: "Pencere", pid: 42 });
    expect(await (await call("GET", "/window/active")).json()).toEqual({ ok: true, title: "Aktif", pid: 42 });
    expect(await (await call("POST", "/window/remember")).json()).toEqual({ ok: true });
    expect(remembered).toBe(1);
    expect(await (await call("GET", "/screen/info")).json()).toEqual({
      scale: 1.25,
      geometry: { ok: true, width: 1600, height: 900 },
    });
  });
});
