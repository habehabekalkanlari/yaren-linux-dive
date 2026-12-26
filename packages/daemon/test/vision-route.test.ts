import { describe, expect, test } from "bun:test";
import { bad, body, json } from "../src/http";
import { registerVisionRoutes, visionBody, type OnRoute, type Route } from "../src/routes/vision";
import type { VisionRunResult } from "../src/vision-run";
import type { VisionResult } from "../src/vision-loop";

/**
 * `/vision/run` route testleri — SADECE HTTP katmanı.
 * Gerçek koşu sahtelenir; route'un sözleşmesi (gövde doğrulama, durum kodları, yanıt şekli) sınanır.
 */

function makeRouter() {
  const routes: [string, RegExp, Route][] = [];
  const on: OnRoute = (method, path, h) => {
    routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h]);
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
  return { on, call };
}

const loopResult = (over: Partial<VisionResult> = {}): VisionResult => ({
  ok: true,
  reason: "done",
  rounds: 3,
  message: "Tamamlandı",
  answer: "iş bitti",
  trail: ["1: Tıkla sol (500, 250)", "2: Yaz (5 karakter)", "3: bitti"],
  ...over,
});

function setup(result: VisionRunResult | (() => Promise<VisionRunResult>), opts: { running?: boolean } = {}) {
  const { on, call } = makeRouter();
  const seen: { goal: string; session: string | null | undefined }[] = [];
  let running = opts.running ?? false;
  registerVisionRoutes(on, {
    runVision: async (o) => {
      seen.push({ goal: o.goal, session: o.session });
      return typeof result === "function" ? result() : result;
    },
    running: () => running,
    json,
    bad,
    body,
  });
  return { call, seen, setRunning: (v: boolean) => (running = v) };
}

describe("POST /vision/run: gövde doğrulama", () => {
  test("goal metin değilse 400 (koşu başlamaz)", async () => {
    let called = 0;
    const { call } = setup(async () => {
      called++;
      return { ok: true, result: loopResult(), applied: 0, cards: 0 };
    });
    for (const payload of [{}, { goal: 5 }, { goal: null }]) {
      const r = await call("POST", "/vision/run", payload);
      expect(r.status).toBe(400);
      expect((await r.json()).error).toContain("goal");
    }
    expect(called).toBe(0);
  });

  test("boş gövde 400", async () => {
    const { call } = setup({ ok: true, result: loopResult(), applied: 0, cards: 0 });
    const url = new URL("http://127.0.0.1:4096/vision/run");
    const r = await call("POST", "/vision/run", undefined);
    expect(url.pathname).toBe("/vision/run");
    expect(r.status).toBe(400);
  });
});

describe("POST /vision/run: başarılı koşu", () => {
  test("özet + answer + applied/cards + trail döner", async () => {
    const { call, seen } = setup({ ok: true, result: loopResult(), applied: 2, cards: 2 });
    const r = await call("POST", "/vision/run", { goal: "hesap makinesini aç", session: "s1" });
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b).toEqual({
      ok: true,
      reason: "done",
      rounds: 3,
      message: "Tamamlandı",
      answer: "iş bitti",
      applied: 2,
      cards: 2,
      trail: ["1: Tıkla sol (500, 250)", "2: Yaz (5 karakter)", "3: bitti"],
    });
    expect(seen).toEqual([{ goal: "hesap makinesini aç", session: "s1" }]);
  });

  test("session verilmezse null gider", async () => {
    const { call, seen } = setup({ ok: true, result: loopResult(), applied: 0, cards: 0 });
    await call("POST", "/vision/run", { goal: "x" });
    expect(seen[0].session).toBeNull();
  });

  test("döngü sebebi korunur (done dışı: screen_changed)", async () => {
    const { call } = setup({ ok: true, result: loopResult({ ok: false, reason: "screen_changed", answer: undefined, message: "Ekran değişti" }), applied: 0, cards: 1 });
    const b = await (await call("POST", "/vision/run", { goal: "x" })).json();
    expect(b.reason).toBe("screen_changed");
    expect(b.answer).toBeNull();
    expect(b.trail).toHaveLength(3);
  });
});

describe("POST /vision/run: hata yolları", () => {
  test("anahtar yok → 400 ve net mesaj", async () => {
    const { call } = setup({ ok: false, status: 400, error: "Vision için Google API anahtarı yok. GOOGLE_API_KEY veya GEMINI_API_KEY ortam değişkenini ayarla." });
    const r = await call("POST", "/vision/run", { goal: "x" });
    expect(r.status).toBe(400);
    const b = await r.json();
    expect(b.ok).toBe(false);
    expect(b.error).toContain("GEMINI_API_KEY");
  });

  test("eşzamanlı ikinci istek → 409", async () => {
    const { call } = setup({ ok: false, status: 409, error: "Bir vision koşusu zaten çalışıyor; bitmesini bekle" });
    const r = await call("POST", "/vision/run", { goal: "x" });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toContain("zaten çalışıyor");
  });

  test("çökme → 500", async () => {
    const { call } = setup({ ok: false, status: 500, error: "Vision koşusu çöktü: beklenmedik" });
    expect((await call("POST", "/vision/run", { goal: "x" })).status).toBe(500);
  });
});

describe("GET /vision/status", () => {
  test("kilit durumunu bildirir", async () => {
    const s = setup({ ok: true, result: loopResult(), applied: 0, cards: 0 }, { running: false });
    expect(await (await s.call("GET", "/vision/status")).json()).toEqual({ running: false });
    s.setRunning(true);
    expect(await (await s.call("GET", "/vision/status")).json()).toEqual({ running: true });
  });
});

describe("visionBody", () => {
  test("hata sonucunu sadeleştirir", () => {
    expect(visionBody({ ok: false, status: 400, error: "yok" })).toEqual({ ok: false, error: "yok" });
  });
});
