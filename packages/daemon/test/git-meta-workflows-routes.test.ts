import { describe, expect, test } from "bun:test";
import { bad, body, json } from "../src/http";
import { registerGitRoutes, type OnRoute, type Route } from "../src/routes/git";
import { registerMetaRoutes } from "../src/routes/meta";
import { registerWorkflowRoutes } from "../src/routes/workflows";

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

describe("git route modülü — kayıt ve akış", () => {
  test("route kaydı ve git/status akışı: worktree, diff, snapshot, fallback", async () => {
    const { routes, on, call } = makeRouter();
    const snapshots: string[] = [];
    const paths: string[] = [];
    const sessions = {
      get: (id: string) =>
        id === "s1" ? { id: "s1", worktree: "/tmp/wt", project: "/tmp/proj" } : id === "s2" ? { id: "s2", worktree: null, project: "/tmp/p2" } : null,
      savedDiff: () => "DIFF-1",
      snapshot: async (id: string) => void snapshots.push(id),
    };
    const gitStatus = (async (p: string) => {
      paths.push(p);
      return p === "/tmp/fail" ? { ok: false, error: "yok", files: [] } : { ok: true, files: ["a.txt"], diff: "D" };
    }) as any;

    registerGitRoutes(on, { sessions, gitStatus, json });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["GET /git/status"]);

    // oturumdan worktree yolu + başarılı git + snapshot
    const r1 = await call("GET", "/git/status?session=s1");
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ ok: true, files: ["a.txt"] });
    expect(paths.at(-1)).toBe("/tmp/wt");
    expect(snapshots).toEqual(["s1"]);

    // proje fallback (worktree yok)
    await call("GET", "/git/status?session=s2");
    expect(paths.at(-1)).toBe("/tmp/p2");

    // path parametresi oturumdan önce gelir, oturum yoksa snapshot yok
    const r3 = await call("GET", "/git/status?session=s1&path=/tmp/fail");
    expect(await r3.json()).toMatchObject({ ok: false, error: "yok", restored: true, diff: "DIFF-1" });
    expect(paths.at(-1)).toBe("/tmp/fail");

    // yol yoksa uydurma yok, açıklayıcı hata
    const r4 = await call("GET", "/git/status?session=yok");
    expect(await r4.json()).toEqual({ ok: false, error: "Bu oturumda proje/worktree yok", files: [], diff: "" });
  });
});

describe("meta route modülü — kayıt ve akış", () => {
  test("mcp/tools, composer, audit salt okunur akışları", async () => {
    const { routes, on, call } = makeRouter();
    const limits: number[] = [];
    registerMetaRoutes(on, {
      listAllTools: (async () => [{ name: "fs" }]) as any,
      listSkills: (() => ["skill-a"]) as any,
      tailAudit: ((limit: number) => {
        limits.push(limit);
        return [{ eylem: "x" }];
      }) as any,
      json,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["GET /mcp/tools", "GET /composer", "GET /audit"]);

    expect(await (await call("GET", "/mcp/tools")).json()).toEqual([{ name: "fs" }]);
    const composer = await (await call("GET", "/composer")).json();
    expect(composer.skills).toEqual(["skill-a"]);
    expect(Array.isArray(composer.commands)).toBe(true);

    const audit = await (await call("GET", "/audit?limit=5")).json();
    expect(audit.entries).toEqual([{ eylem: "x" }]);
    expect(limits.at(-1)).toBe(5);
    await call("GET", "/audit");
    expect(limits.at(-1)).toBe(100);
  });
});

describe("workflows route modülü — kayıt ve akış", () => {
  test("confirm, workflows, speculation route'ları birebir çalışır", async () => {
    const { routes, on, call } = makeRouter();
    registerWorkflowRoutes(on, {
      workflows: {
        list: () => [{ id: "w1", trigger: "x" }],
        remove: (id: string) => id === "w1",
      } as any,
      classifyConfirmationReply: ((t: string) => (t === "evet" ? "yes" : "no")) as any,
      speculativePrewarmEnabled: () => false,
      predictSpeculativeIntent: ((t: string) => ({ kind: "predict", t })) as any,
      preparePlan: ((i: any) => ({ steps: [i.kind] })) as any,
      json,
      bad,
      body,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "POST /confirm/reply",
      "GET /workflows",
      "DELETE /workflows/:id",
      "GET /speculation/status",
      "POST /speculation/predict",
    ]);

    expect(await (await call("POST", "/confirm/reply", { text: "evet" })).json()).toEqual({ intent: "yes" });
    expect(await (await call("POST", "/confirm/reply", { text: "hayır" })).json()).toEqual({ intent: "no" });

    expect(await (await call("GET", "/workflows")).json()).toEqual({ workflows: [{ id: "w1", trigger: "x" }] });
    expect(await (await call("DELETE", "/workflows/w1")).json()).toEqual({ ok: true });
    const missing = await call("DELETE", "/workflows/yok");
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toBe("Tarif yok");

    const status = await (await call("GET", "/speculation/status")).json();
    expect(status.prewarm).toBe(false);
    expect(status.timing).toBeTruthy();
    expect(status.note).toContain("Speculation");
    expect(await (await call("POST", "/speculation/predict", { text: "tıkla" })).json()).toEqual({
      intent: { kind: "predict", t: "tıkla" },
      prepare: { steps: ["predict"] },
    });
  });
});
