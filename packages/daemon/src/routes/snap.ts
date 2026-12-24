import { resolveRequestId } from "../http";
import type { SnapFeature } from "../snap";

/**
 * Parmak şıklatma (snap) route'ları.
 * Auth, x-request-id başlığı, broadcast ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type SnapRouteDeps = {
  snap: SnapFeature;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerSnapRoutes(on: OnRoute, deps: SnapRouteDeps) {
  const { snap, json, body } = deps;

  on("GET", "/snap/status", () => json(snap.status()));
  on("POST", "/snap/test", async (req) => {
    let b: any = {};
    try {
      b = await body(req);
    } catch (e) { console.warn(`[daemon] req=${resolveRequestId(req)} /snap/test gövdesi okunamadı: ${(e as Error).message}`); }
    const r = await snap.simulate({ silence: b?.silence === true });
    return json(r, r.status === "ignored" ? 409 : r.status === "error" ? 500 : 200);
  });
}
