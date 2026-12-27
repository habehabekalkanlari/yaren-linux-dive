/** Ada composer'ının "ekran:" ile başlayan mesajlarını görsel koşuya yönlendiren saf mantık. */

export const VISION_PREFIX = "ekran:";
export const VISION_WORKING_TEXT = "ekrana bakıyorum";

export type IslandComposerMessage =
  | { kind: "vision"; goal: string }
  | { kind: "chat"; text: string };

export type VisionRunResponse = {
  ok?: boolean;
  reason?: string | null;
  rounds?: number;
  message?: string | null;
  answer?: string | null;
  applied?: number;
  cards?: number;
  trail?: string[];
  error?: string | null;
};

export type VisionFetcher = <T = any>(
  path: string,
  opts?: { method?: string; body?: unknown; timeoutMs?: number },
) => Promise<T>;

/** "ekran:" önekli mesajın kalanını hedef yapar; diğer mesajlar mevcut sohbet yolunda kalır. */
export function parseIslandComposerMessage(text: string): IslandComposerMessage {
  const t = String(text ?? "").trim();
  if (t.startsWith(VISION_PREFIX)) {
    return { kind: "vision", goal: t.slice(VISION_PREFIX.length).trim() };
  }
  return { kind: "chat", text: t };
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function appliedCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** Maskotta gösterilecek kısa sonuç özeti: "N adım · cevap" ya da "N adım · hata: neden". */
export function visionStatusSummary(r: VisionRunResponse | null | undefined): string {
  const steps = `${appliedCount(r?.applied)} adım`;
  if (r?.ok === true) {
    const answer = clean(r.answer) || clean(r.message) || clean(r.reason) || "tamamlandı";
    return `${steps} · ${answer}`;
  }
  const error = clean(r?.error);
  if (error) return `${steps} · hata: ${error}`;
  const reason = clean(r?.reason);
  const message = clean(r?.message);
  const detail = reason && message && message !== reason ? `${message} (${reason})` : message || reason || "bilinmeyen hata";
  return `${steps} · hata: ${detail}`;
}

function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message.trim()) return e.message.trim();
  const text = clean(e);
  return text || "bilinmeyen hata";
}

/**
 * Görsel koşuyu başlatır: önce "ekrana bakıyorum", bitince sonuç özeti bildirilir.
 * Uzun sürebilecek koşu için istek zaman aşımı kapalıdır; tüm hatalar özete dönüşür.
 */
export async function runIslandVision(
  goal: string,
  fetcher: VisionFetcher,
  onStatus?: (status: string) => void,
): Promise<string> {
  onStatus?.(VISION_WORKING_TEXT);
  try {
    const r = await fetcher<VisionRunResponse>("/vision/run", { body: { goal }, timeoutMs: 0 });
    const summary = visionStatusSummary(r);
    onStatus?.(summary);
    return summary;
  } catch (e) {
    const summary = visionStatusSummary({ ok: false, error: errorMessage(e) });
    onStatus?.(summary);
    return summary;
  }
}

/** Ada bileşeni için durum güncelleyen küçük sarmalayıcı. */
export function createIslandVisionStatus(onStatus: (status: string) => void) {
  return {
    run: (goal: string, fetcher: VisionFetcher) => runIslandVision(goal, fetcher, onStatus),
  };
}
