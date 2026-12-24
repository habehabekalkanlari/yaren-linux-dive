import { describe, expect, test } from "bun:test";
import { bad, body, json } from "../src/http";
import { registerSystemRoutes, type OnRoute, type Route } from "../src/routes/system";
import { registerTerminalRoutes } from "../src/routes/terminal";
import { registerMultirunRoutes } from "../src/routes/multirun";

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

describe("system route modülü — kayıt ve akış", () => {
  test("2 route kaydedilir; /health ve /status beklenen alanları döner", async () => {
    const { routes, on, call } = makeRouter();
    registerSystemRoutes(on, {
      version: "9.9.9",
      selectedStatus: async () => ({ id: "ollama", label: "Ollama", up: true, models: ["qwen"], remote: false }),
      ydotoolStatus: (async () => ({ ok: true, reason: "" })) as any,
      sec: { mode: "assist", liveMode: false },
      json,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["GET /health", "GET /status"]);

    expect(await (await call("GET", "/health")).json()).toEqual({ ok: true });

    const st = await (await call("GET", "/status")).json();
    expect(st).toMatchObject({
      ok: true,
      name: "yaren-linux-dive",
      version: "9.9.9",
      model: "var",
      live: false,
      mode: "assist",
    });
    expect(st.providers[0]).toMatchObject({ id: "ollama", label: "Ollama", up: true, models: 1, selected: true });
    expect(st.ydotool).toEqual({ ok: true, reason: "" });
    expect(typeof st.data_dir).toBe("string");
    expect(typeof st.worktree_root).toBe("string");
  });

  test("model yoksa /status model='Model yok' döner", async () => {
    const { on, call } = makeRouter();
    registerSystemRoutes(on, {
      version: "0.1.0",
      selectedStatus: async () => ({ id: "ollama", label: "Ollama", up: false, models: [], error: "kapalı", remote: false }),
      ydotoolStatus: (async () => ({ ok: false, reason: "yok" })) as any,
      sec: { mode: "manual", liveMode: true },
      json,
    });
    const st = await (await call("GET", "/status")).json();
    expect(st.model).toBe("Model yok");
    expect(st.providers[0].error).toBe("kapalı");
    expect(st.live).toBe(true);
  });
});

describe("terminal route modülü — kayıt ve akış", () => {
  test("3 HTTP route kaydedilir; list/create/delete akışı", async () => {
    const { routes, on, call } = makeRouter();
    const created: any[] = [];
    const killed: string[] = [];
    registerTerminalRoutes(on, {
      pty: {
        list: () => [{ id: "t1" }],
        create: (o: any) => {
          created.push(o);
          return { id: "t2", ...o };
        },
        kill: (id: string) => void killed.push(id),
      } as any,
      json,
      body,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "GET /terminal",
      "POST /terminal/create",
      "DELETE /terminal/:id",
    ]);

    expect(await (await call("GET", "/terminal")).json()).toEqual({ terminals: [{ id: "t1" }] });
    const res = await call("POST", "/terminal/create", { cwd: "/tmp", cols: 80, rows: 24 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: "t2", cwd: "/tmp", cols: 80, rows: 24 });
    expect(created).toEqual([{ cwd: "/tmp", cols: 80, rows: 24 }]);
    expect(await (await call("DELETE", "/terminal/t1")).json()).toEqual({ ok: true });
    expect(killed).toEqual(["t1"]);
  });
});

describe("multirun route modülü — kayıt ve akış", () => {
  test("5 route kaydedilir; start/get/list/choose/stop akışı", async () => {
    const { routes, on, call } = makeRouter();
    const started: any[] = [];
    const chosen: any[] = [];
    const m = { id: "m1", runs: [{ key: "r1" }, { key: "r2" }] };
    registerMultirunRoutes(on, {
      multiruns: {
        start: (session: string, text: string, runs: unknown) => {
          started.push({ session, text, runs });
          return session === "s1" ? { ok: true, id: "m1" } : { ok: false, error: "oturum yok" };
        },
        get: (id: string) => (id === "m1" ? m : null),
        listFor: (id: string) => (id === "s1" ? [m] : []),
        choose: (id: string, key: string) => {
          chosen.push({ id, key });
          return key === "r1" ? { ok: true } : { ok: false, error: "run yok" };
        },
        stop: (id: string) => id === "m1",
      } as any,
      proposals: { runDiffs: (key: string) => `diff-${key}` },
      json,
      bad,
      body,
    });
    expect(routes.map(([m2, , , p]) => `${m2} ${p}`)).toEqual([
      "POST /multirun",
      "GET /multirun/:id",
      "GET /sessions/:id/multiruns",
      "POST /multirun/:id/choose",
      "POST /multirun/:id/stop",
    ]);

    const ok = await call("POST", "/multirun", { session: "s1", text: "selam", runs: [{ key: "r1" }] });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, id: "m1" });
    expect(started[0]).toEqual({ session: "s1", text: "selam", runs: [{ key: "r1" }] });
    expect((await call("POST", "/multirun", { session: "yok", text: "x" })).status).toBe(400);

    const got = await (await call("GET", "/multirun/m1")).json();
    expect(got).toMatchObject({ id: "m1", diffs: { r1: "diff-r1", r2: "diff-r2" } });
    expect((await call("GET", "/multirun/yok")).status).toBe(404);

    expect(await (await call("GET", "/sessions/s1/multiruns")).json()).toEqual({ multiruns: [m] });

    expect((await call("POST", "/multirun/m1/choose", { key: "r1" })).status).toBe(200);
    expect(chosen[0]).toEqual({ id: "m1", key: "r1" });
    expect((await call("POST", "/multirun/m1/choose", { key: "r9" })).status).toBe(409);

    expect(await (await call("POST", "/multirun/m1/stop")).json()).toEqual({ stopped: true });
    expect(await (await call("POST", "/multirun/yok/stop")).json()).toEqual({ stopped: false });
  });
});
