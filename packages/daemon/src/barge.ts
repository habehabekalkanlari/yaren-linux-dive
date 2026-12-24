/**
 * Uyarlanabilir barge-in detektörü ve Ses RMS / high-pass parametreleri (saf modül).
 * voice-ear.ts tarafından kullanılır ve geriye dönük uyumluluk için yeniden dışa aktarılır.
 */

/** RMS ölçüm penceresi (ms) — 16 kHz mono s16le'de 960 bayt. */
export const BARGE_WINDOW_MS = 30;
/** TTS başladıktan sonra taban ölçümü için kilitli en kısa süre (ms). */
export const BARGE_LOCK_MS = 500;
/** Taban için en az 8 pencere toplanamazsa kilitleme bu süreye kadar uzar (ms). */
export const BARGE_MAX_LOCK_MS = 2000;
/** Taban örneği sayılacak en düşük RMS (sessizlik/çok kısık ses tabanı düşürmesin). */
export const BARGE_MIN_RMS = 400;
/** Taban hazır olmadan gereken en az pencere sayısı. */
export const BARGE_MIN_WINDOWS = 8;
/** Taban alt sınırı (RMS). */
export const BARGE_FLOOR = 500;
/** 16 kHz mono s16le'de 30 ms'lik RMS penceresi (bayt). */
export const PCM_WINDOW_BYTES = ((16000 * BARGE_WINDOW_MS) / 1000) * 2;

/** Eşik çarpanı: YAREN_BARGE_RATIO (varsayılan 1.3, > 1 olmalı). */
export function bargeRatio(): number {
  const raw = Number(process.env.YAREN_BARGE_RATIO ?? 1.3);
  return Number.isFinite(raw) && raw > 1 ? raw : 1.3;
}

/** Oy penceresi: son kaç pencereye bakılır (YAREN_BARGE_WINDOWS, varsayılan 10 = 300 ms). */
export function bargeWindows(): number {
  const raw = Number(process.env.YAREN_BARGE_WINDOWS ?? 10);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 10;
}

/** Tetik için oy penceresinde gereken en az eşik üstü pencere (YAREN_BARGE_MIN_ABOVE, varsayılan 6). */
export function bargeMinAbove(): number {
  const raw = Number(process.env.YAREN_BARGE_MIN_ABOVE ?? 6);
  if (!Number.isFinite(raw) || raw < 1) return 6;
  return Math.min(Math.floor(raw), bargeWindows());
}

/** Debug logu açık mı? YAREN_BARGE_DEBUG=1 ise açıktır. */
export function bargeDebugEnabled(): boolean {
  return process.env.YAREN_BARGE_DEBUG === "1";
}

/** Mikrofon high-pass kesim frekansı: YAREN_HIGHPASS_HZ (varsayılan 180, 0 = kapalı). */
export function highPassCutoffHz(): number {
  const raw = process.env.YAREN_HIGHPASS_HZ;
  if (raw === undefined || raw.trim() === "") return 180;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 180;
}

function bargeLog(message: string) {
  console.log(`[barge] ${message}`);
}

/** s16le PCM'in RMS değeri (0–32768). Tek tuhaf bayt yok sayılır. */
export function pcmRmsS16le(bytes: Uint8Array): number {
  const n = Math.floor(bytes.length / 2);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 2;
    let v = bytes[o] | (bytes[o + 1] << 8);
    if (v & 0x8000) v -= 0x10000;
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const a = [...values].sort((x, y) => x - y);
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/**
 * Uyarlanabilir barge-in detektörü (saf; zaman dışarıdan `nowMs` ile verilir).
 * - TTS konuşmuyorsa boşta kalır, tetiklemez.
 * - TTS başlayınca ilk 500 ms kilitlidir: RMS > 400 pencereler taban örneği olarak toplanır.
 *   En az 8 örnek gelene kadar (en fazla 2000 ms) taban hazır sayılmaz.
 * - Taban = max(ortanca(örnekler), 500).
 * - Taban hazırsa son `pencere` (varsayılan 10) pencerenin en az `min` (varsayılan 6) tanesi
 *   taban × oran değerini aşarsa bir kez tetikler (kayan pencere çoğunluğu).
 * - TTS bitince (veya reset ile) taban ve oylar sıfırlanır.
 */
export class BargeDetector {
  private speaking = false;
  private startAt = 0;
  private samples: number[] = [];
  private baseline: number | null = null;
  private votes: boolean[] = [];
  private triggered = false;
  /** Debug logu (YAREN_BARGE_DEBUG=1). Kapalıysa ek sayaç tutulmaz. */
  private debug = false;
  private threshold: number | null = null;
  private speechMax = 0;
  private segmentMax = 0;
  private segmentStart = 0;

  /** TTS durumu değişince çağır. Açılışta ölçüm baştan başlar; kapanışta her şey sıfırlanır. */
  setTtsSpeaking(on: boolean, nowMs: number) {
    if (on === this.speaking) return;
    if (!on) this.logTtsEnd();
    this.reset();
    if (on) {
      this.speaking = true;
      this.startAt = nowMs;
      this.debug = bargeDebugEnabled();
      this.segmentStart = nowMs;
    }
  }

  /** Tüm durumu sıfırla (oturum bitince, iptalde). */
  reset() {
    this.speaking = false;
    this.startAt = 0;
    this.samples = [];
    this.baseline = null;
    this.votes = [];
    this.triggered = false;
    this.debug = false;
    this.threshold = null;
    this.speechMax = 0;
    this.segmentMax = 0;
    this.segmentStart = 0;
  }

  /** Bir 30 ms pencerenin RMS'ini işle. Barge gerekiyorsa true döner (TTS başına bir kez). */
  pushWindow(rms: number, nowMs: number): boolean {
    if (!this.speaking || this.triggered) return false;
    if (this.baseline === null) {
      const elapsed = nowMs - this.startAt;
      const collecting = elapsed < BARGE_LOCK_MS || (elapsed < BARGE_MAX_LOCK_MS && this.samples.length < BARGE_MIN_WINDOWS);
      if (collecting) {
        if (rms > BARGE_MIN_RMS) this.samples.push(rms);
        if (this.debug) this.trackDebug(rms, nowMs);
        return false;
      }
      this.baseline = Math.max(median(this.samples), BARGE_FLOOR);
      const ratio = bargeRatio();
      this.threshold = this.baseline * ratio;
      if (this.debug) {
        bargeLog(
          `taban hazır: taban=${Math.round(this.baseline)} eşik=${Math.round(this.threshold)} oran=${ratio} pencere=${bargeWindows()} min=${bargeMinAbove()}`,
        );
      }
    }
    if (this.debug) this.trackDebug(rms, nowMs);
    const threshold = this.baseline * bargeRatio();
    this.threshold = threshold;
    const windows = bargeWindows();
    const minAbove = bargeMinAbove();
    this.votes.push(rms > threshold);
    if (this.votes.length > windows) this.votes.splice(0, this.votes.length - windows);
    let above = 0;
    for (const v of this.votes) if (v) above++;
    if (above >= minAbove) {
      this.triggered = true;
      if (this.debug) {
        bargeLog(`tetiklendi: RMS=${Math.round(rms)} eşik=${Math.round(threshold)} oy=${above}/${windows}`);
      }
      return true;
    }
    return false;
  }

  /** Debug için: en yüksek RMS'leri tut, 500 ms'de bir aralık raporu yaz. */
  private trackDebug(rms: number, nowMs: number) {
    if (rms > this.speechMax) this.speechMax = rms;
    if (rms > this.segmentMax) this.segmentMax = rms;
    const end = nowMs + BARGE_WINDOW_MS;
    if (end - this.segmentStart >= 500) {
      bargeLog(`500ms: en yüksek RMS=${Math.round(this.segmentMax)}`);
      this.segmentMax = 0;
      this.segmentStart = end;
    }
  }

  private logTtsEnd() {
    if (!this.debug) return;
    const threshold = this.threshold ?? (this.baseline === null ? null : this.baseline * bargeRatio());
    bargeLog(
      `TTS bitti: en yüksek RMS=${Math.round(this.speechMax)} eşik=${threshold === null ? "yok" : Math.round(threshold)} tetik=${this.triggered ? "evet" : "hayır"}`,
    );
  }
}
