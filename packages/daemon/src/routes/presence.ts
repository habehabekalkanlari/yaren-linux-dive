import type { runGuideFlow } from "../guide";

/**
 * Ada (presence) ve Guide route'ları: GET /presence/status, POST /guide, POST /island/toggle.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 * Presence durumu server.ts'teki mutable state'ten getter ile okunur; broadcast enjekte edilir.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type PresenceModeValue = "idle" | "listen" | "voice";

export type PresenceRouteDeps = {
  presenceMode: () => PresenceModeValue;
  runGuideFlow: typeof runGuideFlow;
  broadcast: (ev: string, data: unknown) => void;
  sayGuide: (text: string) => void;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerPresenceRoutes(on: OnRoute, deps: PresenceRouteDeps) {
  const { presenceMode, runGuideFlow, broadcast, sayGuide, json, bad, body } = deps;

  on("GET", "/presence/status", () => json({ mode: presenceMode() }));

  /* ---- Guide: öğeyi bul, işaretle (overlay SSE), kısa Türkçe söyle — asla tıklama yok ---- */
  on("POST", "/guide", async (req) => {
    const b = await body(req);
    const query = typeof b.query === "string" ? b.query.trim() : "";
    if (!query) return bad("query gerekli");
    const { result } = await runGuideFlow(query, { broadcast, speak: sayGuide });
    return json(result);
  });

  /* ---- GlobalShortcuts portalının çalışmadığı compositor'larda (ör. Hyprland) yedek Ada toggle ucu ---- */
  on("POST", "/island/toggle", () => {
    broadcast("island:toggle", { at: Date.now() });
    return json({ ok: true });
  });
}
