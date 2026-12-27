import { describe, expect, test } from "bun:test";
import { bad, body, json } from "../src/http";
import { registerPresenceRoutes, type OnRoute, type Route } from "../src/routes/presence";
import { registerTtsRoutes } from "../src/routes/tts";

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

describe("presence route modülü — kayıt ve akış regresyonu", () => {
  test("3 route kaydedilir; presence getter'ı, guide ve island/toggle akışı birebir çalışır", async () => {
    const { routes, on, call } = makeRouter();
    let mode: "idle" | "listen" | "voice" = "idle";
    const calls: any[] = [];
    const broadcasts: any[] = [];
    const said: string[] = [];

    registerPresenceRoutes(on, {
      presenceMode: () => mode,
      runGuideFlow: (async (query: string, opts: any) => {
        calls.push({ query, opts });
        return { result: { found: true, query }, speech: "konuşma" };
      }) as any,
      broadcast: (ev, data) => void broadcasts.push({ ev, data }),
      sayGuide: (t) => void said.push(t),
      json,
      bad,
      body,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["GET /presence/status", "POST /guide", "POST /island/toggle"]);

    expect(await (await call("GET", "/presence/status")).json()).toEqual({ mode: "idle" });
    mode = "listen";
    expect(await (await call("GET", "/presence/status")).json()).toEqual({ mode: "listen" });
    mode = "voice";
    expect(await (await call("GET", "/presence/status")).json()).toEqual({ mode: "voice" });

    // boş/eksik query → 400, runGuideFlow çağrılmaz
    for (const payload of [{}, { query: "   " }, { query: 5 }]) {
      const r = await call("POST", "/guide", payload);
      expect(r.status).toBe(400);
      expect((await r.json()).error).toBe("query gerekli");
    }
    expect(calls).toEqual([]);

    const res = await call("POST", "/guide", { query: "  Kapat  " });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ found: true, query: "Kapat" });
    expect(calls.length).toBe(1);
    expect(calls[0].query).toBe("Kapat"); // trim edilir
    // runGuideFlow'a broadcast ve sayGuide aynen geçirilir
    expect(calls[0].opts.broadcast).toBeTypeOf("function");
    expect(calls[0].opts.speak).toBeTypeOf("function");
    calls[0].opts.broadcast("guide", { query: "Kapat" });
    expect(broadcasts).toEqual([{ ev: "guide", data: { query: "Kapat" } }]);
    calls[0].opts.speak("merhaba");
    expect(said).toEqual(["merhaba"]);

    const tog = await call("POST", "/island/toggle");
    expect(tog.status).toBe(200);
    expect(await tog.json()).toEqual({ ok: true });
    expect(broadcasts.at(-1)?.ev).toBe("island:toggle");
    expect(typeof broadcasts.at(-1)?.data?.at).toBe("number");
  });
});

describe("tts route modülü — kayıt ve akış regresyonu", () => {
  test("3 route kaydedilir; status/say/stop akışı ve hata kodları birebir", async () => {
    const { routes, on, call } = makeRouter();
    const spoken: string[] = [];
    const cancelled: string[] = [];
    const status = { ok: true, engine: "piper", muted: false };
    let speakResult: any = { ok: true, id: "s1" };

    registerTtsRoutes(on, {
      ttsStatus: (() => status) as any,
      speakTts: ((text: string) => {
        spoken.push(text);
        return speakResult;
      }) as any,
      cancelTts: ((reason: string) => void cancelled.push(reason)) as any,
      json,
      bad,
      body,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["GET /tts/status", "POST /tts/say", "POST /tts/stop"]);

    expect(await (await call("GET", "/tts/status")).json()).toEqual(status);

    // boş metin → 400, speakTts çağrılmaz
    const empty = await call("POST", "/tts/say", { text: "   " });
    expect(empty.status).toBe(400);
    expect((await empty.json()).error).toBe("Metin boş");
    expect(spoken).toEqual([]);

    // başarılı seslendirme → 200 + r gövdesi
    const ok = await call("POST", "/tts/say", { text: "merhaba" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, id: "s1" });
    expect(spoken).toEqual(["merhaba"]);

    // motor hata verirse → 503 + {ok:false,error}
    speakResult = { ok: false, error: "Piper modeli yok" };
    const fail = await call("POST", "/tts/say", { text: "merhaba" });
    expect(fail.status).toBe(503);
    expect(await fail.json()).toEqual({ ok: false, error: "Piper modeli yok" });

    // stop → cancelTts("kullanıcı")
    const stop = await call("POST", "/tts/stop");
    expect(stop.status).toBe(200);
    expect(await stop.json()).toEqual({ ok: true });
    expect(cancelled).toEqual(["kullanıcı"]);
  });
});
