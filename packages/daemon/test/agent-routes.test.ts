import { describe, expect, test } from "bun:test";
import { AgentTasks } from "../src/agent-tasks";
import type { BriefingService } from "../src/briefing";
import { bad, body, json } from "../src/http";
import { registerAgentRoutes, type OnRoute, type Route } from "../src/routes/agent";

/** server.ts'teki on() ile aynı regex üretimi; yakalanan route'ları sırayla gezmek için. */
function makeRouter() {
  const routes: [string, RegExp, Route, string][] = [];
  const on: OnRoute = (method, path, h) => {
    routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h, path]);
    return routes.length;
  };
  const agentTasks = new AgentTasks(() => {}, undefined, () => {});
  const briefing = { get: () => ({ date: "2026-01-15", message: "günaydın" }) } as unknown as BriefingService;
  const sessions = { get: (id: string) => (id === "s1" ? { worktree: null } : null) };
  registerAgentRoutes(on, { agentTasks, briefing, sessions, json, bad, body });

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
  return { routes, call };
}

describe("agent route modülü — kayıt ve temel akış regresyonu", () => {
  test("8 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes } = makeRouter();
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "GET /agent/briefing",
      "GET /agent/tasks",
      "GET /agent/tasks/:id",
      "POST /agent/tasks",
      "POST /agent/tasks/:id/confirm",
      "POST /agent/tasks/:id/pause",
      "POST /agent/tasks/:id/resume",
      "POST /agent/tasks/:id/cancel",
    ]);
  });

  test("POST /agent/tasks doğrulama hataları: boş gövde 400, geçersiz steps 400, bilinmeyen oturum 404", async () => {
    const { call } = makeRouter();

    const empty = await call("POST", "/agent/tasks", {});
    expect(empty.status).toBe(400);
    expect((await empty.json()).error).toBe("Plan için text gerekli");

    const badSteps = await call("POST", "/agent/tasks", { text: "selam", steps: [] });
    expect(badSteps.status).toBe(400);
    expect((await badSteps.json()).error).toContain("steps 1..");

    const badSession = await call("POST", "/agent/tasks", { text: "selam", session: "olmayan" });
    expect(badSession.status).toBe(404);
    expect((await badSession.json()).error).toBe("Oturum yok");

    const badSessionId = await call("POST", "/agent/tasks", { text: "selam", sessionId: "olmayan" });
    expect(badSessionId.status).toBe(404);
  });

  test("briefing, listeleme, get 404 ve cancel akışı birebir çalışır", async () => {
    const { call } = makeRouter();

    expect((await (await call("GET", "/agent/briefing")).json()).message).toBe("günaydın");
    expect((await (await call("GET", "/agent/tasks")).json()).tasks).toEqual([]);

    const created = await call("POST", "/agent/tasks", { text: "dosyaları özetle", session: "s1" });
    expect(created.status).toBe(200);
    const task = (await created.json()).task;
    expect(task).toMatchObject({ session: "s1", status: "plan" });

    const list = await (await call("GET", "/agent/tasks")).json();
    expect(list.tasks.length).toBe(1);
    const one = await call("GET", `/agent/tasks/${task.id}`);
    expect(one.status).toBe(200);
    expect((await one.json()).task.id).toBe(task.id);
    expect((await call("GET", "/agent/tasks/yok")).status).toBe(404);

    // plan durumunda pause/resume 409; bilinmeyen id 404
    expect((await call("POST", `/agent/tasks/${task.id}/pause`)).status).toBe(409);
    expect((await call("POST", `/agent/tasks/${task.id}/resume`)).status).toBe(409);
    expect((await call("POST", "/agent/tasks/yok/pause")).status).toBe(404);
    expect((await call("POST", "/agent/tasks/yok/confirm")).status).toBe(404);

    const cancelled = await call("POST", `/agent/tasks/${task.id}/cancel`);
    expect(cancelled.status).toBe(200);
    expect((await cancelled.json()).task.status).toBe("cancelled");
    // sonlandırılmış görev tekrar iptal/onay edilemez → 409
    expect((await call("POST", `/agent/tasks/${task.id}/cancel`)).status).toBe(409);
    expect((await call("POST", `/agent/tasks/${task.id}/confirm`)).status).toBe(409);
  });
});
