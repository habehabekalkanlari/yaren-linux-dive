import { SPEC_TIMING } from "../speculation";
import type { predictSpeculativeIntent, preparePlan, speculativePrewarmEnabled } from "../speculation";
import type { classifyConfirmationReply } from "../safety";
import type { WorkflowService } from "../workflows";

/**
 * Onay yanıtı, iş akışı tarifleri ve speculation route'ları.
 * Auth, x-request-id, broadcast ve guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type WorkflowRouteDeps = {
  workflows: WorkflowService;
  classifyConfirmationReply: typeof classifyConfirmationReply;
  speculativePrewarmEnabled: typeof speculativePrewarmEnabled;
  predictSpeculativeIntent: typeof predictSpeculativeIntent;
  preparePlan: typeof preparePlan;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerWorkflowRoutes(on: OnRoute, deps: WorkflowRouteDeps) {
  const { workflows, classifyConfirmationReply, speculativePrewarmEnabled, predictSpeculativeIntent, preparePlan, json, bad, body } = deps;

  on("POST", "/confirm/reply", async (req) => {
    const b = await body(req);
    return json({ intent: classifyConfirmationReply(String(b.text ?? "")) });
  });
  /* ---- run_task: bekleyen görev zinciri ---- */
  on("GET", "/workflows", () => json({ workflows: workflows.list() }));
  on("DELETE", "/workflows/:id", (_r, _u, [id]) => (workflows.remove(id) ? json({ ok: true }) : bad("Tarif yok", 404)));
  on("GET", "/speculation/status", () => json({ timing: SPEC_TIMING, prewarm: speculativePrewarmEnabled(), note: "Speculation yalnızca hazırlık yapar; tıklamaz, yazmaz, açmaz" }));
  on("POST", "/speculation/predict", async (req) => {
    const b = await body(req);
    const intent = predictSpeculativeIntent(String(b.text ?? ""));
    return json({ intent, prepare: preparePlan(intent) });
  });
}
