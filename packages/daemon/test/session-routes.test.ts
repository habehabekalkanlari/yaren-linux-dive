import { describe, expect, test } from "bun:test";
import { bad, body, json } from "../src/http";
import { registerSessionRoutes, type OnRoute, type Route } from "../src/routes/sessions";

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

type Decision = "allow" | "deny" | "auto" | "timeout";

/** Test için sahte servisler; accept akışında çağrı sırası ve argümanlar izlenir. */
function setup(opts: { decision?: Decision; applyOk?: boolean } = {}) {
  const { routes, on, call } = makeRouter();
  const calls: {
    requested?: any;
    applied?: any[];
    denied?: any[];
    snapshots: string[];
    audits: any[];
    updates: any[];
  } = { applied: [], denied: [], snapshots: [], audits: [], updates: [] };
  const session = { id: "s1", worktree: "/tmp/wt", unread: 1 };
  const proposal = { id: "p1", session_id: "s1", status: "pending", path: "a.txt", diff: "DIFF" };
  const sessions: any = {
    running: new Map([["s1", {}]]),
    list: () => [{ id: "s1" }],
    create: async (o: any) => {
      if (o.title === "bozuk") throw new Error("oluşturulamadı");
      return { id: "s2", ...o };
    },
    get: (id: string) => (id === "s1" ? session : id === "s-nowt" ? { id: "s-nowt", worktree: null } : null),
    update: (id: string, patch: any) => {
      calls.updates.push({ id, patch });
      return { ...session, ...patch };
    },
    messages: () => [{ text: "m" }],
    notes: () => [{ text: "n" }],
    savedDiff: () => "SAVED",
    history: () => [{ id: "old" }],
    finish: async () => {},
    reopen: () => {},
    remove: () => {},
    snapshot: async (id: string) => void calls.snapshots.push(id),
  };
  const proposals: any = {
    list: (id: string, all: boolean) => [{ id: "p1", all, session: id }],
    pendingCount: () => 1,
    reject: (id: string) => (id === "p1" ? { ok: true } : { ok: false, error: "Öneri yok" }),
    get: (id: string) => {
      if (id === "p1") return proposal;
      if (id === "p-nonpend") return { ...proposal, id, status: "applied" };
      if (id === "p-nowt") return { ...proposal, id, session_id: "s-nowt" };
      return null;
    },
    auditDenied: (p: any, decision: string) => void calls.denied.push({ p, decision }),
    apply: (id: string, worktree: string, decision: string) => {
      calls.applied.push({ id, worktree, decision });
      return opts.applyOk === false ? { ok: false, error: "uygulanamadı" } : { ok: true, path: "a.txt" };
    },
  };
  const sec: any = {
    request: async (o: any) => {
      calls.requested = o;
      return opts.decision ?? "allow";
    },
  };
  registerSessionRoutes(on, {
    sessions,
    proposals,
    sec,
    audit: (e: any) => void calls.audits.push(e),
    json,
    bad,
    body,
  });
  return { routes, call, calls };
}

describe("sessions route modülü — kayıt ve akış regresyonu", () => {
  test("11 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes } = setup();
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "GET /sessions",
      "POST /sessions",
      "GET /sessions/:id",
      "GET /history",
      "POST /sessions/:id/finish",
      "POST /sessions/:id/reopen",
      "PATCH /sessions/:id",
      "DELETE /sessions/:id",
      "GET /sessions/:id/proposals",
      "POST /proposals/:id/reject",
      "POST /proposals/:id/accept",
    ]);
  });

  test("oturum CRUD: liste, create hata mesajı, get unread sıfırlama, history, finish/reopen/patch/delete", async () => {
    const { call, calls } = setup();

    expect(await (await call("GET", "/sessions")).json()).toEqual({ sessions: [{ id: "s1" }] });
    const badCreate = await call("POST", "/sessions", { title: "bozuk" });
    expect(badCreate.status).toBe(400);
    expect((await badCreate.json()).error).toBe("oluşturulamadı");

    const created = await call("POST", "/sessions", { title: "yeni", goal: "g", project: "", task: "t" });
    expect(await created.json()).toEqual({ session: { id: "s2", title: "yeni", goal: "g", project: null, task: "t" } });

    const got = await (await call("GET", "/sessions/s1")).json();
    expect(got).toMatchObject({ session: { id: "s1" }, messages: [{ text: "m" }], notes: [{ text: "n" }], savedDiff: "SAVED", pendingProposals: 1 });
    expect(got.running).toBe(true);
    expect(calls.updates[0]).toEqual({ id: "s1", patch: { unread: 0 } });
    expect((await call("GET", "/sessions/yok")).status).toBe(404);

    expect(await (await call("GET", "/history")).json()).toEqual({ sessions: [{ id: "old" }] });

    const fin = await call("POST", "/sessions/s1/finish");
    expect(await fin.json()).toEqual({ ok: true });
    expect(calls.audits.at(-1)).toEqual({ model: null, action: "gorev", command: "s1", result: "bitti → Geçmiş", session: "s1" });
    expect((await call("POST", "/sessions/yok/finish")).status).toBe(404);

    expect(await (await call("POST", "/sessions/s1/reopen")).json()).toEqual({ ok: true });
    const patched = await call("PATCH", "/sessions/s1", { title: "T", pinned: true, model: "m" });
    expect(await patched.json()).toMatchObject({ session: { id: "s1", title: "T", pinned: 1, model: "m" } });
    expect(calls.updates.at(-1)).toEqual({ id: "s1", patch: { title: "T", goal: undefined, pinned: 1, model: "m" } });

    expect(await (await call("DELETE", "/sessions/s1")).json()).toEqual({ ok: true });
    expect(calls.audits.at(-1)).toEqual({ model: null, action: "gorev", command: "s1", result: "silindi (yalnızca bu oturum + diff'i)", session: "s1" });
    expect((await call("DELETE", "/sessions/yok")).status).toBe(404);
  });

  test("proposals list/reject akışı", async () => {
    const { call } = setup();
    expect(await (await call("GET", "/sessions/s1/proposals?all=1")).json()).toEqual({
      proposals: [{ id: "p1", all: true, session: "s1" }],
    });
    expect(await (await call("GET", "/sessions/s1/proposals")).json()).toEqual({
      proposals: [{ id: "p1", all: false, session: "s1" }],
    });
    expect(await (await call("POST", "/proposals/p1/reject")).json()).toEqual({ ok: true });
    const no = await call("POST", "/proposals/yok/reject");
    expect(no.status).toBe(409);
    expect((await no.json()).error).toBe("Öneri yok");
  });

  test("accept — KABUL yolu: izin kartı istenir, uygulanır, snapshot alınır", async () => {
    const { call, calls } = setup({ decision: "allow" });
    const res = await call("POST", "/proposals/p1/accept");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, path: "a.txt" });

    // sec.request argümanları birebir
    expect(calls.requested).toMatchObject({
      action: "file_write",
      summary: "Dosyaya yaz: a.txt",
      detail: "DIFF",
      session: "s1",
    });
    expect(calls.requested.signal).toBeInstanceOf(AbortSignal);
    expect(calls.applied).toEqual([{ id: "p1", worktree: "/tmp/wt", decision: "allow" }]);
    expect(calls.denied).toEqual([]);
    expect(calls.snapshots).toEqual(["s1"]);
  });

  test("accept — RED yolu: auditDenied çağrılır, apply yapılmaz, 403 döner", async () => {
    const { call, calls } = setup({ decision: "deny" });
    const res = await call("POST", "/proposals/p1/accept");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "İzin kartı: reddedildi — dosya değişmedi" });
    expect(calls.requested).toMatchObject({ action: "file_write", summary: "Dosyaya yaz: a.txt", detail: "DIFF", session: "s1" });
    expect(calls.denied.length).toBe(1);
    expect(calls.denied[0].decision).toBe("deny");
    expect(calls.applied).toEqual([]);
    expect(calls.snapshots).toEqual([]);
  });

  test("accept — ZAMAN AŞIMI yolu: red gibi davranır, mesaj 'zaman aşımı (reddedildi)'", async () => {
    const { call, calls } = setup({ decision: "timeout" });
    const res = await call("POST", "/proposals/p1/accept");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("İzin kartı: zaman aşımı (reddedildi) — dosya değişmedi");
    expect(calls.denied[0].decision).toBe("timeout");
    expect(calls.applied).toEqual([]);
  });

  test("accept — ön kontroller: olmayan/sonlanmış öneri 409, worktree yoksa 409 (sec çağrılmaz)", async () => {
    const { call, calls } = setup();
    expect((await call("POST", "/proposals/yok/accept")).status).toBe(409);
    expect((await call("POST", "/proposals/p-nonpend/accept")).status).toBe(409);
    const noWt = await call("POST", "/proposals/p-nowt/accept");
    expect(noWt.status).toBe(409);
    expect((await noWt.json()).error).toBe("Bu görevin worktree'si yok");
    expect(calls.requested).toBeUndefined();
    expect(calls.applied).toEqual([]);
  });

  test("accept — apply başarısızsa 409 döner, snapshot alınmaz", async () => {
    const { call, calls } = setup({ decision: "auto", applyOk: false });
    const res = await call("POST", "/proposals/p1/accept");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "uygulanamadı" });
    expect(calls.applied).toEqual([{ id: "p1", worktree: "/tmp/wt", decision: "auto" }]);
    expect(calls.snapshots).toEqual([]);
  });
});
