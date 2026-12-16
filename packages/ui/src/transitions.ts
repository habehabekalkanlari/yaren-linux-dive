/**
 * Ekran geçişleri için güvenlik ağı: geçiş takılırsa UI donmasın.
 * 3 saniye içinde dönüş olmazsa çağıran tarafı (workspace'e zorla dön) tetikler.
 */
export const TRANSITION_TIMEOUT_MS = 3000;

export type TimeoutResult<T> = { ok: true; value: T } | { ok: false; timedOut: boolean };

/** Bir sözü en fazla `ms` bekler; süre dolarsa { ok:false, timedOut:true } döner (askıda promise bırakmaz). */
export function withTimeout<T>(p: Promise<T>, ms = TRANSITION_TIMEOUT_MS): Promise<TimeoutResult<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, timedOut: true });
    }, Math.max(0, ms));
    p.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: true, value });
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, timedOut: false });
      },
    );
  });
}

/** 3 sn'lik tek atım zamanlayıcı; dönen fonksiyon iptal eder (temizlik). */
export function transitionWatchdog(onTimeout: () => void, ms = TRANSITION_TIMEOUT_MS): () => void {
  const t = setTimeout(() => onTimeout(), Math.max(0, ms));
  return () => clearTimeout(t);
}

/** Ekran görünür mü? (Electron HUD penceresi gizlenince visibilityState "hidden" olur.) */
export function screenStillVisible(doc: Document = document): boolean {
  return doc.visibilityState === "visible";
}
