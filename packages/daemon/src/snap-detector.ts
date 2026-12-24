/**
 * Parmak şıklatma algılama (snap-detector).
 *
 * - Saf algılama: 16 kHz mono s16le PCM'de 20–30 ms'lik ani ses patlaması (tepe ≥ eşik ve ≥ taban × oran) → şıklatma.
 * - Akış: SnapDetector pencereleri biriktirir, geçmiş pencerelerin medyanını taban sayar, cooldown ile tek şıklatmayı
 *   bir kez tetikler.
 * - Mikrofon: PipeWire (parec) → ALSA (arecord). Yoksa/hata verirse ÇÖKMEZ: durum "Mikrofon bulunamadı", 5 sn'de bir
 *   yeniden dener. Test için YAREN_MIC_CMD ile sahte kaynak (ör. sahte PCM üreten betik) verilebilir.
 */

export const SNAP_SAMPLE_RATE = 16000;
export const SNAP_WINDOW_MS = 25; // 20–30 ms patlama
export const SNAP_MIN_PEAK = 4000; // int16 tepe eşiği (~%12 tam skala)
export const SNAP_MIN_RATIO = 6; // taban çizgisinin kaç katı
export const SNAP_COOLDOWN_MS = 900; // tek şıklatma = tek tetik

export type SnapConfig = {
  sampleRate?: number;
  windowMs?: number;
  minPeak?: number;
  minRatio?: number;
  cooldownMs?: number;
};

export type SnapAnalysis = {
  detected: boolean;
  peak: number;
  baseline: number;
  ratio: number;
  trigger?: boolean;
};

export type PipWindow = { title: string; app: string };

/** Aktif pencere video uygulaması mı? Chrome / Chromium / VLC / MPV (appClass üzerinden; uydurma yok). */
export function isVideoWindow(w: PipWindow): boolean {
  const a = (w.app || "").toLowerCase();
  return ["chrome", "chromium", "google-chrome", "vlc", "mpv"].some((k) => a.includes(k));
}

const windowSamplesOf = (cfg: SnapConfig): number =>
  Math.max(1, Math.round(((cfg.sampleRate ?? SNAP_SAMPLE_RATE) * (cfg.windowMs ?? SNAP_WINDOW_MS)) / 1000));

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

/**
 * Akış algılayıcı: gelen PCM parçalarını tam pencerelere böler.
 * Taban = önceki pencerelerin medyan tepe değeri (en fazla son 24 pencere). Pencere tepe değeri
 * minPeak'ten büyük ve taban × minRatio'dan büyükse patlama var sayılır; cooldown içinde tekrar tetiklenmez.
 */
export class SnapDetector {
  private pending = new Int16Array(0);
  private history: number[] = [];
  private lastTriggerAt = -Infinity;
  private readonly ws: number;
  private readonly minPeak: number;
  private readonly minRatio: number;
  private readonly cooldownMs: number;

  constructor(cfg: SnapConfig = {}) {
    this.ws = windowSamplesOf(cfg);
    this.minPeak = cfg.minPeak ?? SNAP_MIN_PEAK;
    this.minRatio = cfg.minRatio ?? SNAP_MIN_RATIO;
    this.cooldownMs = cfg.cooldownMs ?? SNAP_COOLDOWN_MS;
  }

  push(pcm: Int16Array, now = Date.now()): SnapAnalysis {
    // pending + yeni parça
    const merged = new Int16Array(this.pending.length + pcm.length);
    merged.set(this.pending);
    merged.set(pcm, this.pending.length);

    let maxPeak = 0;
    let snapBaseline = 0;
    let snapPeak = 0;
    let detected = false;
    let i = 0;
    for (; i + this.ws <= merged.length; i += this.ws) {
      let peak = 0;
      for (let j = i; j < i + this.ws; j++) {
        const v = merged[j] < 0 ? -merged[j] : merged[j];
        if (v > peak) peak = v;
      }
      if (peak > maxPeak) maxPeak = peak;
      const base = Math.max(1, median(this.history));
      if (this.history.length >= 2 && peak >= this.minPeak && peak >= base * this.minRatio && !detected) {
        detected = true;
        snapPeak = peak;
        snapBaseline = base;
      }
      this.history.push(peak);
      if (this.history.length > 24) this.history.shift();
    }
    this.pending = merged.slice(i); // pencereye tamamlanmayan kuyruk

    const baseline = detected ? snapBaseline : Math.max(1, median(this.history));
    const peak = detected ? snapPeak : maxPeak;
    let trigger = false;
    if (detected && now - this.lastTriggerAt >= this.cooldownMs) {
      trigger = true;
      this.lastTriggerAt = now;
    }
    return { detected, peak, baseline, ratio: Number((peak / baseline).toFixed(2)), trigger };
  }
}

/** Tek seferlik analiz (tüm PCM'i bir kerede tara) — /snap/test ve birim testleri için. */
export function detectSnapInPcm(pcm: Int16Array, cfg: SnapConfig = {}): SnapAnalysis {
  const d = new SnapDetector({ ...cfg, cooldownMs: 0 });
  return d.push(pcm, 0);
}

/** Sahte şıklatma PCM'i: 300 ms düşük gürültü + 100. ms'de 25 ms'lik yüksek patlama (int16). */
export function syntheticSnapPcm(opts: { sampleRate?: number; seconds?: number; noise?: number; burstAmp?: number } = {}): Int16Array {
  const sr = opts.sampleRate ?? SNAP_SAMPLE_RATE;
  const total = Math.round(sr * (opts.seconds ?? 0.3));
  const noise = opts.noise ?? 300;
  const burst = opts.burstAmp ?? 20000;
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const pcm = new Int16Array(total);
  for (let i = 0; i < total; i++) pcm[i] = Math.round((rnd() * 2 - 1) * noise);
  const start = Math.round(sr * 0.1);
  const len = Math.round((sr * SNAP_WINDOW_MS) / 1000);
  for (let i = start; i < Math.min(total, start + len); i++) pcm[i] = Math.round((rnd() * 2 - 1) * burst);
  return pcm;
}

/** Sessiz/gürültülü ama şıklatmasız PCM (negatif test). */
export function syntheticSilencePcm(sampleRate = SNAP_SAMPLE_RATE, seconds = 0.3): Int16Array {
  const total = Math.round(sampleRate * seconds);
  let seed = 777;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const pcm = new Int16Array(total);
  for (let i = 0; i < total; i++) pcm[i] = Math.round((rnd() * 2 - 1) * 120);
  return pcm;
}

/* ------------------------------ Mikrofon (PipeWire / ALSA) ------------------------------ */

export type MicStatus = { available: boolean; source: string | null; reason: string };

/** Mikrofon komutu: YAREN_MIC_CMD (test) → parec (PipeWire) → arecord (ALSA) → yok. */
export function micCommand(): string[] | null {
  const override = process.env.YAREN_MIC_CMD;
  if (override) {
    try {
      const a = JSON.parse(override);
      if (Array.isArray(a) && a.length && a.every((x) => typeof x === "string")) return a as string[];
    } catch { /* JSON değilse boşlukla ayrılarak komut kabul edilir */ }
    const parts = override.split(/\s+/).filter(Boolean);
    return parts.length ? parts : null;
  }
  if (process.env.YAREN_SNAP_MIC === "0") return null;
  if (Bun.which("pw-record")) return ["pw-record", "--target", "alsa_input.pci-0000_00_1f.3.analog-stereo", "--rate", "16000", "--channels", "1", "--format", "s16", "--raw", "-"];
  if (Bun.which("arecord")) return ["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"];
  return null;
}

/**
 * Mikrofon dinleyici: başlatılınca PCM akıtır. Kaynak yoksa/açılamazsa çökmez; durum "Mikrofon bulunamadı" olur ve
 * retryMs'de bir yeniden denenir. stop() süreci öldürür.
 */
export class MicListener {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private active = false;
  private st: MicStatus = { available: false, source: null, reason: "Mikrofon kapalı" };

  constructor(
    private onPcm: (pcm: Int16Array) => void,
    private retryMs = 5000,
  ) {}

  status(): MicStatus {
    return { ...this.st };
  }

  start() {
    if (this.active) return;
    if (process.env.YAREN_SNAP_MIC === "0") {
      this.st = { available: false, source: null, reason: "Mikrofon devre dışı (YAREN_SNAP_MIC=0)" };
      return;
    }
    this.active = true;
    this.connect();
  }

  stop() {
    this.active = false;
    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = null;
    }
    if (this.proc) {
      try {
        this.proc.kill();
      } catch { /* süreç zaten kapanmış olabilir */ }
      this.proc = null;
    }
    this.st = { available: false, source: null, reason: "Mikrofon kapalı" };
  }

  private scheduleRetry() {
    if (!this.active) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, this.retryMs);
  }

  private connect() {
    if (!this.active || this.proc) return;
    const cmd = micCommand();
    if (!cmd) {
      this.st = { available: false, source: null, reason: "Mikrofon bulunamadı (parec/arecord yok)" };
      this.scheduleRetry();
      return;
    }
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    } catch (e) {
      this.st = { available: false, source: cmd[0], reason: `Mikrofon bulunamadı (${(e as Error).message})` };
      this.scheduleRetry();
      return;
    }
    this.proc = proc;
    this.st = { available: false, source: cmd[0], reason: "Mikrofon açılıyor…" };
    let gotData = false;
    let timedOut = false;
    // 2 sn içinde hiç PCM gelmezse: kaynak açılmış görünse de mikrofon çalışmıyor → "Mikrofon bulunamadı"
    const noData = setTimeout(() => {
      if (gotData || this.proc !== proc) return;
      timedOut = true;
      try {
        proc.kill();
      } catch { /* süreç zaten kapanmış olabilir */ }
    }, 2000);
    (async () => {
      try {
        let carry = new Uint8Array(0);
        for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
          let bytes = chunk as Uint8Array;
          if (carry.length) {
            const m = new Uint8Array(carry.length + bytes.length);
            m.set(carry);
            m.set(bytes, carry.length);
            bytes = m;
          }
          const even = bytes.length - (bytes.length % 2);
          carry = even === bytes.length ? new Uint8Array(0) : bytes.slice(even);
          if (even > 0) {
            gotData = true;
            this.st = { available: true, source: cmd[0], reason: "dinleniyor" };
            const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + even);
            this.onPcm(new Int16Array(ab));
          }
        }
      } catch (e) { console.warn(`[snap] mikrofon akışı okunamadı: ${(e as Error).message}`); }
    })();
    void proc.exited.then(async (code) => {
      clearTimeout(noData);
      if (this.proc === proc) this.proc = null;
      if (!this.active) return;
      let errText = "";
      try {
        errText = await new Response(proc.stderr as ReadableStream).text();
      } catch { /* stderr okunamazsa boş kalır */ }
      const firstLine = errText
        .split("\n")
        .map((l) => l.trim())
        .find(Boolean);
      this.st = {
        available: false,
        source: cmd[0],
        reason: timedOut
          ? "Mikrofon bulunamadı: veri akışı yok"
          : gotData
            ? "Mikrofon akışı durdu"
            : `Mikrofon bulunamadı: ${(firstLine ?? `çıkış kodu ${code}`).slice(0, 120)}`,
      };
      this.scheduleRetry();
    });
  }
}
