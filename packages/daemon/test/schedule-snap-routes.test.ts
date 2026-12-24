import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { bad, body, json } from "../src/http";
import { Scheduler } from "../src/scheduler";
import { Security } from "../src/security";
import { SnapFeature } from "../src/snap";
import { registerScheduleRoutes, type OnRoute, type Route } from "../src/routes/schedules";
import { registerSnapRoutes } from "../src/routes/snap";

/** server.ts'teki on() ile aynı regex üretimi; yakalanan route'ları sırayla gezmek için. */
function makeRouter() {
  const routes: [string, RegExp, Route, string][] = [];
  const on: OnRoute = (method, path, h) => {
    routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h, path]);
    return routes.length;
  };
  async function call(method: string, path: string, payload?: unknown, opts: { raw?: string; headers?: Record<string, string> } = {}) {
    const url = new URL("http://127.0.0.1:4096" + path);
    const req = new Request(url, {
      method,
      headers: opts.headers ?? (payload !== undefined ? { "content-type": "application/json" } : undefined),
      body: opts.raw !== undefined ? opts.raw : payload !== undefined ? JSON.stringify(payload) : undefined,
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

const freshDb = () => openDb(join(mkdtempSync(join(tmpdir(), "yaren-routes-")), "t.db"));

describe("schedules route modülü — kayıt ve temel akış", () => {
  test("4 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes, on } = makeRouter();
    const scheduler = new Scheduler(freshDb(), async () => {}, () => {});
    registerScheduleRoutes(on, { scheduler, json, bad, body });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "GET /schedules",
      "POST /schedules",
      "PATCH /schedules/:id",
      "DELETE /schedules/:id",
    ]);
  });

  test("CRUD: oluştur, listele, güncelle, sil; doğrulama hataları 400", async () => {
    const { on, call } = makeRouter();
    const scheduler = new Scheduler(freshDb(), async () => {}, () => {}, () => new Date(2026, 0, 15, 8, 0, 0));
    registerScheduleRoutes(on, { scheduler, json, bad, body });

    expect((await (await call("POST", "/schedules", { text: "", time: "09:00" })).json()).error).toBe("Görev metni boş");
    const created = await call("POST", "/schedules", { text: "özetle", time: "09:00" });
    expect(created.status).toBe(200);
    const sch = (await created.json()).schedule;
    expect(sch).toMatchObject({ text: "özetle", time: "09:00", enabled: 1 });
    expect((await (await call("GET", "/schedules")).json()).schedules.length).toBe(1);

    expect((await call("PATCH", "/schedules/yok", { text: "x" })).status).toBe(400);
    expect((await call("PATCH", `/schedules/${sch.id}`, { time: "25:00" })).status).toBe(400);
    const updated = await call("PATCH", `/schedules/${sch.id}`, { enabled: false });
    expect((await updated.json()).schedule.enabled).toBe(0);

    expect((await (await call("DELETE", `/schedules/${sch.id}`)).json()).ok).toBe(true);
    expect((await (await call("GET", "/schedules")).json()).schedules.length).toBe(0);
  });
});

describe("snap route modülü — kayıt ve temel akış", () => {
  test("2 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes, on } = makeRouter();
    const db = freshDb();
    const sec = new Security(db, () => {});
    const snap = new SnapFeature({ sec, enabled: () => false });
    registerSnapRoutes(on, { snap, json, body });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["GET /snap/status", "POST /snap/test"]);
  });

  test("/snap/status ayar kapalıyken ignored durumu döner; /snap/test sessizlikte 409 verir", async () => {
    const { on, call } = makeRouter();
    const db = freshDb();
    const sec = new Security(db, () => {});
    const snap = new SnapFeature({ sec, enabled: () => false });
    registerSnapRoutes(on, { snap, json, body });

    const st = await (await call("GET", "/snap/status")).json();
    expect(st.enabled).toBe(false);
    expect(typeof st.live).toBe("boolean");

    const r = await call("POST", "/snap/test", { silence: true });
    expect(r.status).toBe(409);
    expect((await r.json()).status).toBe("ignored");
  });

  test("/snap/test bozuk JSON'u yutar, loglar ve akışı bozmaz", async () => {
    const { on, call } = makeRouter();
    const db = freshDb();
    const sec = new Security(db, () => {});
    const snap = new SnapFeature({ sec, enabled: () => false });
    registerSnapRoutes(on, { snap, json, body });

    const seen: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => void seen.push(a.map(String).join(" "));
    let r: Response;
    try {
      r = await call("POST", "/snap/test", undefined, {
        raw: "{bozuk",
        headers: { "content-type": "application/json", "x-request-id": "test-snap-route" },
      });
    } finally {
      console.warn = orig;
    }
    // Bozuk gövde 400 değil: varsayılan b ile simülasyon devam eder (ayar kapalı → ignored/409)
    expect(r.status).toBe(409);
    expect((await r.json()).status).toBe("ignored");
    expect(seen.some((s) => s.includes("req=test-snap-route") && s.includes("/snap/test gövdesi okunamadı"))).toBe(true);
  });
});
