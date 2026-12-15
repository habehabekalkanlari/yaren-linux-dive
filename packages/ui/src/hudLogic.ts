/** HUD karar mantığı — saf fonksiyonlar (birim testli). */
export type HudSession = { status?: string } | undefined;
export type HudMsg = { role: string; content: string };

export const isRunning = (streaming: boolean, s: HudSession) => streaming || s?.status === "running" || s?.status === "waiting";

export const runLabel = (s: HudSession) => (s?.status === "waiting" ? "Seni bekliyor" : "Çalışıyor");

export const lastTask = (messages: HudMsg[]) => [...messages].reverse().find((m) => m.role === "user")?.content ?? null;

/** Esc: çalışıyorsa durdurur, çalışmıyorsa HUD'ı kapatır. */
export const escAction = (running: boolean): "stop" | "hide" => (running ? "stop" : "hide");

/** Pencere alanı: okunamazsa daemon'un verdiği gerçek gerekçe, yoksa "okunuyor…". Uydurma yok. */
export function windowText(w: { ok: true; title: string; app: string } | { ok: false; error: string } | null) {
  if (!w) return "okunuyor…";
  return w.ok ? `${w.title} · ${w.app}` : w.error;
}
