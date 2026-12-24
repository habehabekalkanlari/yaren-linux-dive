import type { MultiRuns } from "../multirun";

/**
 * Çoklu çalıştırma route'ları: /multirun*, /sessions/:id/multiruns.
 * Auth, x-request-id, broadcast ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type MultirunRouteDeps = {
  multiruns: MultiRuns;
  proposals: { runDiffs(runId: string): unknown };
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerMultirunRoutes(on: OnRoute, deps: MultirunRouteDeps) {
  const { multiruns, proposals, json, bad, body } = deps;

  on("POST", "/multirun", async (req) => {
    const b = await body(req);
    const r = multiruns.start(String(b.session ?? ""), String(b.text ?? ""), b.runs);
    return r.ok ? json(r) : bad(r.error);
  });
  on("GET", "/multirun/:id", (_r, _u, [id]) => {
    const m = multiruns.get(id);
    if (!m) return bad("Yok", 404);
    return json({ ...m, diffs: Object.fromEntries(m.runs.map((r) => [r.key, proposals.runDiffs(r.key)])) });
  });
  on("GET", "/sessions/:id/multiruns", (_r, _u, [id]) => json({ multiruns: multiruns.listFor(id) }));
  on("POST", "/multirun/:id/choose", async (req, _u, [id]) => {
    const b = await body(req);
    const r = multiruns.choose(id, String(b.key ?? ""));
    return r.ok ? json(r) : bad(r.error, 409);
  });
  on("POST", "/multirun/:id/stop", (_r, _u, [id]) => json({ stopped: multiruns.stop(id) }));
}
