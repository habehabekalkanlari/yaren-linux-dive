import type { VisionRunResult } from "../vision-run";

/**
 * `/vision/run` route'u — SADECE HTTP katmanı.
 * Üretim bağlaması (capture → model → onay → uygulama) `vision-run.ts`tedir ve buraya enjekte edilir.
 * Auth, x-request-id, köken ve gövde korumaları server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type VisionRouteDeps = {
  /** Gerçek koşu (testlerde sahte). Hedef doğrulaması ve tek döngü kilidi burada; route yalnız iletir. */
  runVision: (opts: { goal: string; session?: string | null; signal?: AbortSignal }) => Promise<VisionRunResult>;
  /** Döngü şu an çalışıyor mu? (`/vision/status` için) */
  running: () => boolean;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

/** Döngü sonucunu API gövdesine çevirir. `trail` her zaman döner (UI günlüğü / hata ayıklama). */
export function visionBody(r: VisionRunResult) {
  if (!r.ok) return { ok: false, error: r.error };
  return {
    ok: r.result.ok,
    reason: r.result.reason,
    rounds: r.result.rounds,
    message: r.result.message,
    answer: r.result.answer ?? null,
    applied: r.applied,
    cards: r.cards,
    trail: r.result.trail,
  };
}

export function registerVisionRoutes(on: OnRoute, deps: VisionRouteDeps) {
  const { runVision, running, json, bad, body } = deps;

  on("GET", "/vision/status", () => json({ running: running() }));

  on("POST", "/vision/run", async (req) => {
    const b = await body(req);
    if (typeof b.goal !== "string") return bad("goal: metin gerekli");
    const session = typeof b.session === "string" && b.session ? b.session : null;
    // İstemci bağlantıyı keserse koşu da durur (AbortController server.ts'te req.signal ile).
    const r = await runVision({ goal: b.goal, session, signal: req.signal });
    // Tüm yanıtlar `{ ok, ... }` sözleşmesine uyar: hata da visionBody'den geçer.
    return json(visionBody(r), r.ok ? 200 : r.status);
  });
}
