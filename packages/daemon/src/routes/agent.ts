import type { AgentTasks } from "../agent-tasks";
import type { BriefingService } from "../briefing";

/**
 * Ajan görev çekirdeği (FAZ A) route'ları: dry-run plan → onay → güvenli adımlar.
 * Auth, x-request-id, broadcast ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type AgentRouteDeps = {
  agentTasks: AgentTasks;
  briefing: BriefingService;
  sessions: { get(id: string): { worktree?: string | null } | null };
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerAgentRoutes(on: OnRoute, deps: AgentRouteDeps) {
  const { agentTasks, briefing, sessions, json, bad, body } = deps;

  on("GET", "/agent/briefing", () => json(briefing.get()));
  on("GET", "/agent/tasks", () => json({ tasks: agentTasks.list() }));
  on("GET", "/agent/tasks/:id", (_r, _u, [id]) => {
    const task = agentTasks.get(id);
    return task ? json({ task }) : bad("Görev yok", 404);
  });
  on("POST", "/agent/tasks", async (req) => {
    const b = await body(req);
    const sessionId = typeof b.session === "string" ? b.session : typeof b.sessionId === "string" ? b.sessionId : null;
    const s = sessionId ? sessions.get(sessionId) : null;
    if (sessionId && !s) return bad("Oturum yok", 404);
    const wt =
      typeof b.worktree === "string" ? b.worktree : typeof b.root === "string" ? b.root : typeof b.cwd === "string" ? b.cwd : (s?.worktree ?? null);
    const r = agentTasks.create({
      title: typeof b.title === "string" ? b.title : undefined,
      text: typeof b.text === "string" ? b.text : typeof b.goal === "string" ? b.goal : undefined,
      steps: b.steps,
      session: sessionId,
      worktree: wt,
    });
    return r.ok ? json({ task: r.task }) : bad(r.error, 400);
  });
  on("POST", "/agent/tasks/:id/confirm", async (_r, _u, [id]) => {
    const r = await agentTasks.confirm(id);
    return r.ok ? json({ task: r.task }) : bad(r.error, r.code ?? 400);
  });
  on("POST", "/agent/tasks/:id/pause", (_r, _u, [id]) => {
    const r = agentTasks.pause(id);
    return r.ok ? json({ task: r.task }) : bad(r.error, r.code ?? 400);
  });
  on("POST", "/agent/tasks/:id/resume", async (_r, _u, [id]) => {
    const r = await agentTasks.resume(id);
    return r.ok ? json({ task: r.task }) : bad(r.error, r.code ?? 400);
  });
  on("POST", "/agent/tasks/:id/cancel", (_r, _u, [id]) => {
    const r = agentTasks.cancel(id);
    return r.ok ? json({ task: r.task }) : bad(r.error, r.code ?? 400);
  });
}
