import type { PtyManager } from "../pty-manager";

/**
 * Terminal HTTP route'ları. WS /terminal/:id upgrade + websocket handler'ları server.ts start() içinde kalır.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type TerminalRouteDeps = {
  pty: PtyManager;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerTerminalRoutes(on: OnRoute, deps: TerminalRouteDeps) {
  const { pty, json, body } = deps;

  on("GET", "/terminal", () => json({ terminals: pty.list() }));
  on("POST", "/terminal/create", async (req) => {
    const b = await body(req);
    return json(pty.create({ cwd: b.cwd, cols: b.cols, rows: b.rows }));
  });
  on("DELETE", "/terminal/:id", (_r, _u, [id]) => (pty.kill(id), json({ ok: true })));
}
