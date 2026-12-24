import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { bad, body, json } from "../src/http";
import { Security } from "../src/security";
import { registerInputRoutes, type OnRoute, type Route } from "../src/routes/input";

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

const freshDb = () => openDb(join(mkdtempSync(join(tmpdir(), "yaren-input-")), "t.db"));

function setup(opts: { ydoOk?: boolean } = {}) {
  const { routes, on, call } = makeRouter();
  const db = freshDb();
  const broadcasts: { ev: string; data: any }[] = [];
  const sec = new Security(db, (ev, data) => broadcasts.push({ ev, data }));
  const ran: any[] = [];
  const validated: any[] = [];
  let ydoOk = opts.ydoOk ?? true;

  registerInputRoutes(on, {
    sec,
    validateAction: ((raw: any) => {
      validated.push(raw);
      if (raw.x === 999) return null;
      return { action: raw.action, x: raw.x ?? 0, y: raw.y ?? 0 };
    }) as any,
    runAction: (async (a: any, ctx: any) => {
      ran.push({ a, ctx });
      return a.x === 403 ? { status: "denied" } : a.x === 500 ? { status: "error" } : { status: "ok", echo: a.action };
    }) as any,
    ydotoolStatus: (async () => (ydoOk ? { ok: true, reason: "" } : { ok: false, reason: "ydotool yok" })) as any,
    lastPointerPosition: (() => ({ x: 12, y: 34 })) as any,
    json,
    bad,
    body,
  });
  return { routes, call, broadcasts, sec, db, ran, validated, setYdo: (v: boolean) => void (ydoOk = v) };
}

describe("input route modülü — kayıt ve akış regresyonu", () => {
  test("9 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes } = setup();
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "POST /input/mouse_move",
      "POST /input/click",
      "POST /input/type",
      "GET /input/status",
      "GET /permissions",
      "POST /permissions/:id",
      "GET /mode",
      "POST /mode",
      "POST /live",
    ]);
  });

  test("input: coord=image 400, geçersiz parametre 400, runAction bağlamı ve status→HTTP eşlemesi", async () => {
    const { call, ran, validated } = setup();

    const badCoord = await call("POST", "/input/click", { coord: "image" });
    expect(badCoord.status).toBe(400);
    expect((await badCoord.json()).error).toContain("mantıksal");
    expect(validated).toEqual([]);

    const invalid = await call("POST", "/input/click", { x: 999 });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toBe("Geçersiz parametre");

    const ok = await call("POST", "/input/click", { x: 5, y: 7, session: "s1", model: "m" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: "ok", echo: "click" });
    expect(validated.at(-1)).toMatchObject({ action: "click", x: 5, y: 7 });
    expect(ran.at(-1).a).toMatchObject({ action: "click", x: 5, y: 7 });
    expect(ran.at(-1).ctx).toMatchObject({ session: "s1", model: "m", cwd: null });
    expect(ran.at(-1).ctx.signal).toBeInstanceOf(AbortSignal);
    expect(ran.at(-1).ctx.sec).toBeDefined();

    // varsayılan model/session
    await call("POST", "/input/mouse_move", {});
    expect(ran.at(-1).ctx).toMatchObject({ session: null, model: "kullanıcı" });

    // status eşlemesi
    const denied = await call("POST", "/input/type", { x: 403 });
    expect(denied.status).toBe(403);
    const err = await call("POST", "/input/type", { x: 500 });
    expect(err.status).toBe(500);

    const st = await (await call("GET", "/input/status")).json();
    expect(st).toMatchObject({ ydotool: { ok: true }, live: false, pointer: { x: 12, y: 34 } });
  });

  test("izinler: pending liste, allow ve deny ayrı ayrı, geçersiz/olmayan 400/404", async () => {
    const { call, broadcasts, db } = setup();
    const ins = (id: string) =>
      db.run("INSERT INTO permissions(id, session_id, action, summary, detail, decision, mode, created_at) VALUES(?,?,?,?,?,?,?,?)", [
        id, null, "click", "tıkla", "detay", "pending", "ask", Date.now(),
      ]);
    ins("p1");
    ins("p2");

    const list = await (await call("GET", "/permissions")).json();
    expect(list.pending.map((p: any) => p.id).sort()).toEqual(["p1", "p2"]);
    expect(Array.isArray(list.history)).toBe(true);

    // geçersiz karar
    const badDecision = await call("POST", "/permissions/p1", { decision: "maybe" });
    expect(badDecision.status).toBe(400);
    expect((await badDecision.json()).error).toBe("decision: allow | deny");

    // KABUL yolu
    const allow = await call("POST", "/permissions/p1", { decision: "allow" });
    expect(allow.status).toBe(200);
    expect(await allow.json()).toEqual({ ok: true });
    expect(broadcasts.at(-1)).toEqual({ ev: "permission_resolved", data: { id: "p1", decision: "allow" } });

    // RED yolu
    const deny = await call("POST", "/permissions/p2", { decision: "deny" });
    expect(deny.status).toBe(200);
    expect(await deny.json()).toEqual({ ok: true });
    expect(broadcasts.at(-1)).toEqual({ ev: "permission_resolved", data: { id: "p2", decision: "deny" } });

    // zaten karara bağlanmış / bilinmeyen
    const again = await call("POST", "/permissions/p1", { decision: "allow" });
    expect(again.status).toBe(404);
    expect((await again.json()).error).toBe("İzin bulunamadı ya da zaten karara bağlandı");
  });

  test("mod: GET/POST, cycle, geçersiz mod 400 ve broadcast('mode') içeriği", async () => {
    const { call, broadcasts } = setup();

    const initial = await (await call("GET", "/mode")).json();
    expect(initial.mode).toBe("ask");
    expect(initial.modes.map((m: any) => m.id)).toEqual(["ask", "safety_net", "accept_all"]);

    const set = await call("POST", "/mode", { mode: "accept_all" });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ mode: "accept_all", label: "Hepsini kabul et" });
    expect(broadcasts.at(-1)).toEqual({ ev: "mode", data: { mode: "accept_all" } });

    const cycled = await call("POST", "/mode", { cycle: true });
    expect(cycled.status).toBe(200);
    expect((await cycled.json()).mode).toBe("ask"); // accept_all → ask
    expect(broadcasts.at(-1)).toEqual({ ev: "mode", data: { mode: "ask" } });

    const invalid = await call("POST", "/mode", { mode: "yok" });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toBe("Geçersiz mod");
  });

  test("canlı mod: onay yok 403, ydotool yok 409, açma/kapama 200 ve broadcast('live')", async () => {
    const { call, broadcasts, setYdo } = setup({ ydoOk: false });

    expect((await call("POST", "/live", { on: true })).status).toBe(403);
    const noYdo = await call("POST", "/live", { on: true, confirm: "CANLI" });
    expect(noYdo.status).toBe(409);
    expect((await noYdo.json()).error).toBe("Canlı mod açılamadı: ydotool yok");

    setYdo(true);
    const on = await call("POST", "/live", { on: true, confirm: "CANLI" });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ live: true });
    expect(broadcasts.at(-1)).toEqual({ ev: "live", data: { live: true } });

    const off = await call("POST", "/live", { on: false });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ live: false });
    expect(broadcasts.at(-1)).toEqual({ ev: "live", data: { live: false } });
  });
});
