import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, setSetting } from "../src/db";
import { bad, body, json } from "../src/http";
import { createSettings } from "../src/settings-store";
import { registerSettingsRoutes, type OnRoute, type Route } from "../src/routes/settings";
import { registerCapabilityRoutes } from "../src/routes/capabilities";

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

const freshDb = () => openDb(join(mkdtempSync(join(tmpdir(), "yaren-setcaps-")), "t.db"));

describe("settings route modülü — kayıt, sanitizasyon, snap ve broadcast sırası", () => {
  test("GET/POST /settings akışı: setSetting → snap.applySetting → broadcast('settings') sırası korunur", async () => {
    const { routes, on, call } = makeRouter();
    const db = freshDb();
    const settings = createSettings(db);
    const order: string[] = [];
    const broadcasts: { ev: string; data: any }[] = [];
    const snapCalls: boolean[] = [];

    registerSettingsRoutes(on, {
      settings,
      db,
      setSetting: (d, k, v) => {
        order.push("set");
        setSetting(d, k, v);
      },
      snap: {
        applySetting: (enabled: boolean) => {
          order.push("snap");
          snapCalls.push(enabled);
        },
      },
      broadcast: (ev, data) => {
        order.push("broadcast");
        broadcasts.push({ ev, data });
      },
      json,
      bad,
      body,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["GET /settings", "POST /settings"]);

    const initial = await call("GET", "/settings");
    expect(await initial.json()).toEqual(settings());

    const res = await call("POST", "/settings", {
      hotkey: "Ctrl+Alt+K",
      captureMaxEdge: 9999,
      snapEnabled: true,
      island: { preset: "topCenter", palette: "Mist" },
      agentMode: "plan",
    });
    expect(res.status).toBe(200);
    const next = await res.json();
    expect(next).toMatchObject({
      hotkey: "Ctrl+Alt+K",
      captureMaxEdge: 2880, // üst sınır
      snapEnabled: true,
      agentMode: "plan",
      island: { preset: "topCenter", palette: "Mist", trayVisible: true },
    });

    // sıra ve içerik
    expect(order).toEqual(["set", "snap", "broadcast"]);
    expect(snapCalls).toEqual([true]);
    expect(broadcasts).toEqual([{ ev: "settings", data: next }]);
    // DB'ye yazılan değer cevapla aynı; okuma taze
    expect(settings()).toEqual(next);
  });

  test("geçersiz alanlar yok sayılır; snapEnabled yoksa snap.applySetting çağrılmaz, broadcast yine yapılır", async () => {
    const { on, call } = makeRouter();
    const db = freshDb();
    const settings = createSettings(db);
    const order: string[] = [];
    const broadcasts: any[] = [];

    registerSettingsRoutes(on, {
      settings,
      db,
      setSetting: (d, k, v) => {
        order.push("set");
        setSetting(d, k, v);
      },
      snap: { applySetting: () => void order.push("snap") },
      broadcast: (ev, data) => {
        order.push("broadcast");
        broadcasts.push({ ev, data });
      },
      json,
      bad,
      body,
    });

    const res = await call("POST", "/settings", {
      hotkey: "x", // çok kısa → yok sayılır
      captureMaxEdge: "100" as any, // sayı değil → yok sayılır
      agentMode: "geçersiz",
      island: { preset: "left" }, // geçersiz preset → varsayılan
    });
    const next = await res.json();
    expect(next.hotkey).toBe("Super+Space");
    expect(next.captureMaxEdge).toBe(1280);
    expect(next.agentMode).toBe("fast");
    expect(next.island.preset).toBe("bottomCenter");
    expect(order).toEqual(["set", "broadcast"]); // snap çağrısı yok
    expect(broadcasts.length).toBe(1);
    expect(broadcasts[0].ev).toBe("settings");
    expect(broadcasts[0].data).toEqual(next);
  });
});

describe("capabilities route modülü — kayıt ve onboarding akışı", () => {
  const capOk = {
    brain: { ok: true, label: "Yerel Brain", address: "127.0.0.1:8080", provider: "Ollama" },
    ear: { ok: true, model: "seda", reason: undefined },
    screen: { ok: true, source: "kscreen-doctor" },
    microphone: { ok: true, reason: undefined },
    accessibility: { ok: true, reason: undefined },
    sttAvailable: true,
  };

  function setup(caps: any) {
    const { routes, on, call } = makeRouter();
    const db = freshDb();
    const settings = createSettings(db);
    const order: string[] = [];
    const broadcasts: any[] = [];
    registerCapabilityRoutes(on, {
      capabilities: async () => caps,
      settings,
      db,
      setSetting: (d, k, v) => {
        order.push("set");
        setSetting(d, k, v);
      },
      broadcast: (ev, data) => {
        order.push("broadcast");
        broadcasts.push({ ev, data });
      },
      json,
      bad,
      body,
    });
    return { routes, call, db, settings, order, broadcasts };
  }

  test("3 route kaydedilir; GET /capabilities ve GET /onboarding beklenen alanları döner", async () => {
    const { routes, call, db, settings } = setup(capOk);
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["GET /capabilities", "GET /onboarding", "POST /onboarding"]);

    expect(await (await call("GET", "/capabilities")).json()).toEqual(capOk);

    setSetting(db, "app", { onboarding: { completed: true, step: "voice" } });
    const onb = await (await call("GET", "/onboarding")).json();
    expect(onb).toMatchObject({ step: "voice", completed: true, canComplete: true });
    expect(Array.isArray(onb.steps)).toBe(true);
    expect(Array.isArray(onb.permissions)).toBe(true);
    expect(Array.isArray(onb.decisions)).toBe(true);
    expect(onb.capabilities).toEqual(capOk);
    expect(settings().onboarding.step).toBe("voice");
  });

  test("POST /onboarding: STT yoksa completed=true 409 verir, yazma/broadcast olmaz", async () => {
    const { call, order, broadcasts, settings } = setup({ ...capOk, ear: { ok: false, model: null, reason: "yok" }, sttAvailable: false });
    const res = await call("POST", "/onboarding", { completed: true, step: "voice" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("Kurulum tamamlanamaz");
    expect(order).toEqual([]);
    expect(broadcasts).toEqual([]);
    expect(settings().onboarding.completed).toBe(false);
  });

  test("POST /onboarding: adım güncelleme ve tamamlanma yazma+broadcast sırasıyla çalışır", async () => {
    const { call, order, broadcasts, settings } = setup(capOk);

    const step = await call("POST", "/onboarding", { step: "agent" });
    expect(step.status).toBe(200);
    expect(await step.json()).toEqual({ completed: false, step: "agent" });
    expect(order).toEqual(["set", "broadcast"]);
    expect(broadcasts[0].ev).toBe("settings");
    expect(broadcasts[0].data).toMatchObject({ onboarding: { completed: false, step: "agent" } });

    order.length = 0;
    broadcasts.length = 0;
    const done = await call("POST", "/onboarding", { completed: true, step: "bilinmeyen" });
    expect(done.status).toBe(200);
    // geçersiz adım varsayılana düşer
    expect(await done.json()).toEqual({ completed: true, step: "permissions" });
    expect(order).toEqual(["set", "broadcast"]);
    expect(broadcasts[0].data.onboarding).toEqual({ completed: true, step: "permissions" });
    expect(settings().onboarding).toEqual({ completed: true, step: "permissions" });
  });
});
