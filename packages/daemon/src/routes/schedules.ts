import type { Scheduler } from "../scheduler";

/**
 * Zamanlanmış görev route'ları.
 * Auth, x-request-id, broadcast ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type ScheduleRouteDeps = {
  scheduler: Scheduler;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerScheduleRoutes(on: OnRoute, deps: ScheduleRouteDeps) {
  const { scheduler, json, bad, body } = deps;

  on("GET", "/schedules", () => json({ schedules: scheduler.list() }));
  on("POST", "/schedules", async (req) => {
    const r = scheduler.create(await body(req));
    return r.ok ? json(r) : bad(r.error);
  });
  on("PATCH", "/schedules/:id", async (req, _u, [id]) => {
    const r = scheduler.update(id, await body(req));
    return r.ok ? json(r) : bad(r.error);
  });
  on("DELETE", "/schedules/:id", (_r, _u, [id]) => (scheduler.remove(id), json({ ok: true })));
}
