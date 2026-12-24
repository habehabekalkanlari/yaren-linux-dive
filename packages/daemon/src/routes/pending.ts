import type { PressService } from "../press";
import type { TaskService } from "../task";
import type { TypeService } from "../type";

/**
 * Bekleyen işlem yönetimi route'ları: press_element / run_task / type_element onay bekleyenler.
 * Auth, x-request-id, broadcast ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type PendingRouteDeps = {
  taskService: TaskService;
  pressService: PressService;
  typeService: TypeService;
  /** run_task zinciri adımlarını sohbete yaz + SSE'ye yayınla. */
  presentTaskStep: (session: string | null, text: string, kind?: string) => void;
  /** Seslendirme (Piper); TTS kapalıysa sessizce geçer. */
  sayOut: (text: string) => void;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerPendingRoutes(on: OnRoute, deps: PendingRouteDeps) {
  const { taskService, pressService, typeService, presentTaskStep, sayOut, json, body } = deps;

  on("GET", "/task/pending", () => json({ pending: taskService.pendingCount() }));
  on("POST", "/task/cancel", async (req) => {
    const b = await body(req);
    const session = typeof b.session === "string" && b.session ? b.session : null;
    const cancelled = taskService.cancel(session, {
      session,
      step: (msg, kind, sid) => presentTaskStep(sid ?? session, msg, kind),
      speak: sayOut,
    });
    return json({ cancelled });
  });
  on("GET", "/press/pending", () => json({ pending: pressService.pendingCount() }));
  on("POST", "/press/cancel", async (req) => {
    const b = await body(req);
    const session = typeof b.session === "string" && b.session ? b.session : null;
    return json({ cancelled: pressService.cancel(session) });
  });
  on("GET", "/type/pending", () => json({ pending: typeService.pendingCount() }));
  on("POST", "/type/cancel", async (req) => {
    const b = await body(req);
    const session = typeof b.session === "string" && b.session ? b.session : null;
    return json({ cancelled: typeService.cancel(session) });
  });
}
