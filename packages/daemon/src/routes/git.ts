import type { status as gitStatus } from "../git";

/**
 * Git durumu route'u.
 * Auth, x-request-id ve guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type GitRouteDeps = {
  sessions: {
    get(id: string): { id: string; worktree?: string | null; project?: string | null } | null;
    savedDiff(id: string): string | null | undefined;
    snapshot(id: string): Promise<unknown>;
  };
  gitStatus: typeof gitStatus;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
};

export function registerGitRoutes(on: OnRoute, deps: GitRouteDeps) {
  const { sessions, gitStatus, json } = deps;

  on("GET", "/git/status", async (_r, url) => {
    const sid = url.searchParams.get("session");
    const s = sid ? sessions.get(sid) : null;
    const path = url.searchParams.get("path") || s?.worktree || s?.project;
    if (!path) return json({ ok: false, error: "Bu oturumda proje/worktree yok", files: [], diff: s ? (sessions.savedDiff(s.id) ?? "") : "" });
    const st = await gitStatus(path);
    if (!st.ok && s) return json({ ...st, diff: sessions.savedDiff(s.id) ?? "", restored: true }); // worktree silinmişse son diff.patch
    if (s && st.ok) await sessions.snapshot(s.id).catch(() => {}); // görülen diff her zaman diske de yazılır
    return json(st);
  });
}
