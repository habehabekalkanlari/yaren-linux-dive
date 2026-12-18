import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { audit } from "./audit";
import { DATA_DIR } from "./config";
import { HighPassFilter } from "./high-pass";
import { checkFinal, isLikelyForeign, sttLang, sttMinConfidence, vadRms } from "./stt-guard";

export { HighPassFilter } from "./high-pass";

/**
 * Yaren'in yerel kulağı — Seda v0.2 (varsayılan, Türkçe) veya Earlybird-29M (Moonshine streaming)
 * ile CANLI konuşma → metin. Motor `YAREN_STT_ENGINE=seda|earlybird` ile seçilir; varsayılan seda.
 *
 * - Ses bu makineden ÇIKMAZ: modeller yerel dizinden yüklenir, ağ yok.
 * - Seda: Python `<veri>/voice-seda/venv/bin/python` (YAREN_SEDA_PYTHON), model
 *   `<veri>/voice-seda/model` (YAREN_SEDA_MODEL), mode `balanced` (YAREN_SEDA_MODE), threads 2
 *   (YAREN_SEDA_THREADS). Seda eksikse sessizce Earlybird'e DÜŞÜLMEZ; açık hata verilir.
 * - Earlybird: Python `<veri>/voice/venv` (YAREN_VOICE_PYTHON), model `voice/model`
 *   (YAREN_VOICE_MODEL_DIR); kurulum: `bash packages/daemon/src/voice/setup-venv.sh`.
 * - Akış: daemon mikrofonu (parec → arecord; 16 kHz mono s16le) → worker stdin →
 *   stdout JSON satırları (ready / update / final / error) → SSE (`POST /voice/ear/stream`).
 * - Model yüklemesi bu CPU'da ~12-30 sn sürer: daemon açılışında ve her oturum bitince worker
 *   arka planda ısıtılır (`prewarmEar`, TTL 10 dk; `YAREN_VOICE_PREWARM=0` kapatır). Isınma
 *   sürerken açılan oturum hazır olana kadar bekler; hata vermez.
 * - Dinleme yalnızca kullanıcı başlatınca olur. Durdurunca (`POST /voice/ear/stop`) mikrofon
 *   kapanır, worker kalan sesi çözüp `final` yollar. Bağlantı kesilirse süreçler öldürülür.
 * - Model / venv / mikrofon yoksa açıkça söylenir; metin UYDURULMAZ.
 */

export type EarEngine = "seda" | "earlybird";

export type EarStatus = {
  ok: boolean;
  engine: EarEngine;
  model: string;
  mode?: string;
  reason?: string;
  hint?: string;
  python?: string;
  /** Sıcak (yüklenmiş) worker hazır mı? İlk basışı hızlandırır. */
  warm?: boolean;
};

export type EarWord = [string, number];

export type EarEvent =
  | { ev: "ready"; loadMs: number; sr: number; step: number }
  | { ev: "update"; t: number; text: string; words: EarWord[]; guess: EarWord[] }
  | { ev: "final"; t: number; text: string; words: EarWord[]; guess: EarWord[] }
  | { ev: "barge" }
  | { ev: "error"; message: string };

/* ------------------------------ barge-in (TTS'i kullanıcı sesiyle kesme) ------------------------------ */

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
const PCM_WINDOW_BYTES = ((16000 * BARGE_WINDOW_MS) / 1000) * 2;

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

const VOICE_SRC = join(import.meta.dir, "voice");
export const EAR_WORKER = join(VOICE_SRC, "earlybird_worker.py");
export const EAR_MODEL = join(VOICE_SRC, "model");
export const EAR_VENV = join(DATA_DIR, "voice", "venv");
export const EAR_SETUP = "bash packages/daemon/src/voice/setup-venv.sh";
export const SEDA_WORKER = join(VOICE_SRC, "seda_worker.py");
export const SEDA_VENV = join(DATA_DIR, "voice-seda", "venv");
export const SEDA_MODEL = join(DATA_DIR, "voice-seda", "model");
const SEDA_MODEL_FILES = [
  "encoder.int8.onnx",
  "decoder.onnx",
  "joiner.int8.onnx",
  "tokens.txt",
  "lm/rnnlm.int8.onnx",
  "lm/2gram.fst",
  "vad/silero_vad.onnx",
];
const MODEL_FILES = ["config.json", "tokenizer.json", "earlybird.safetensors"];
const PY_DEPS = ["torch", "transformers", "numpy", "safetensors"];

/** STT motoru: YAREN_STT_ENGINE=earlybird seçilmedikçe seda (yeni varsayılan). */
export function sttEngine(): EarEngine {
  return (process.env.YAREN_STT_ENGINE || "").trim().toLowerCase() === "earlybird" ? "earlybird" : "seda";
}

/** Seda model dizini: YAREN_SEDA_MODEL → `<veri>/voice-seda/model`. */
export function sedaModelDir(): string {
  return process.env.YAREN_SEDA_MODEL || SEDA_MODEL;
}

/** Seda Python yolu (varlık denetimsiz): YAREN_SEDA_PYTHON → `<veri>/voice-seda/venv/bin/python`. */
export function sedaPythonPath(): string {
  return process.env.YAREN_SEDA_PYTHON || join(SEDA_VENV, "bin", "python");
}

/** Seda Python: YAREN_SEDA_PYTHON veya varsayılan venv; dosya yoksa null. */
export function sedaPython(): string | null {
  const p = sedaPythonPath();
  return existsSync(p) ? p : null;
}

/** Seda modu: YAREN_SEDA_MODE (fast|balanced|accurate; geçersizse balanced). */
export function sedaMode(): "fast" | "balanced" | "accurate" {
  const raw = (process.env.YAREN_SEDA_MODE || "").trim().toLowerCase();
  return raw === "fast" || raw === "accurate" ? raw : "balanced";
}

/** Seda thread sayısı: YAREN_SEDA_THREADS (varsayılan 2, en az 1). */
export function sedaThreads(): number {
  const n = Math.floor(Number(process.env.YAREN_SEDA_THREADS ?? ""));
  return Number.isFinite(n) && n >= 1 ? n : 2;
}

/** Model dizini: YAREN_VOICE_MODEL_DIR (test/override) → repo içi `voice/model`. */
export function earModelDir(): string {
  return process.env.YAREN_VOICE_MODEL_DIR || EAR_MODEL;
}

/** Python: YAREN_VOICE_PYTHON (test/override) → `<veri>/voice/venv/bin/python3`. Yoksa null. */
export function earPython(): string | null {
  const override = process.env.YAREN_VOICE_PYTHON;
  if (override) return existsSync(override) ? override : null;
  const p = join(EAR_VENV, "bin", "python3");
  return existsSync(p) ? p : null;
}

/** venv site-packages içinde eksik bağımlılıklar (override python verilmişse denetlenmez). */
function missingDeps(python: string): string[] {
  const lib = join(python, "..", "..", "lib");
  const roots: string[] = [];
  try {
    for (const d of readdirSync(lib)) if (/^python\d/.test(d)) roots.push(join(lib, d, "site-packages"));
  } catch {}
  if (!roots.length) return [...PY_DEPS];
  return PY_DEPS.filter((m) => !roots.some((r) => existsSync(join(r, m))));
}

function threadsSetting(): number {
  return Math.max(1, Math.floor(Number(process.env.YAREN_VOICE_THREADS || 1)) || 1);
}

function earlybirdStatus(): EarStatus {
  const base = { engine: "earlybird" as const, model: "Earlybird-29M" };
  if (!existsSync(EAR_WORKER)) return { ...base, ok: false, reason: "Yerel kulak worker'ı yok (earlybird_worker.py)", hint: EAR_SETUP };
  const md = earModelDir();
  const missing = MODEL_FILES.filter((f) => !existsSync(join(md, f)));
  if (missing.length) return { ...base, ok: false, reason: `Earlybird modeli yok (${missing.join(", ")})`, hint: EAR_SETUP };
  const python = earPython();
  if (!python) return { ...base, ok: false, reason: "Yerel kulak Python ortamı yok (venv)", hint: EAR_SETUP };
  if (!process.env.YAREN_VOICE_PYTHON) {
    const miss = missingDeps(python);
    if (miss.length) return { ...base, ok: false, reason: `Earlybird bağımlılıkları eksik: ${miss.join(", ")}`, hint: EAR_SETUP };
  }
  return { ...base, ok: true, python, warm: warmEarReady() };
}

function sedaStatus(): EarStatus {
  const base = { engine: "seda" as const, model: "Seda v0.2", mode: sedaMode() };
  if (!existsSync(SEDA_WORKER)) return { ...base, ok: false, reason: "Seda worker'ı yok (seda_worker.py)" };
  const md = sedaModelDir();
  if (!SEDA_MODEL_FILES.every((f) => existsSync(join(md, f)))) {
    return {
      ...base,
      ok: false,
      reason: `Seda modeli bulunamadı: ${md}`,
      hint: "Model dizini: ~/.local/share/yaren-linux-dive/voice-seda/model (YAREN_SEDA_MODEL ile ezilebilir)",
    };
  }
  const python = sedaPython();
  if (!python) {
    return {
      ...base,
      ok: false,
      reason: `Seda Python ortamı yok: ${sedaPythonPath()}`,
      hint: "Seda venv: ~/.local/share/yaren-linux-dive/voice-seda/venv (YAREN_SEDA_PYTHON ile ezilebilir)",
    };
  }
  return { ...base, ok: true, python, warm: warmEarReady() };
}

export function earStatus(): EarStatus {
  return sttEngine() === "earlybird" ? earlybirdStatus() : sedaStatus();
}

/** [ear] logunda açık hata: motor/eksik model sessizce yutulmaz (aynı mesaj tekrarlanmaz). */
let lastEarUnavailableLog = "";
export function logEarUnavailable(st: EarStatus): void {
  const line = `[ear] error engine=${st.engine} reason=${st.reason ?? "bilinmiyor"}${st.hint ? ` hint=${st.hint}` : ""}`;
  if (line === lastEarUnavailableLog) return;
  lastEarUnavailableLog = line;
  console.log(line);
}

/** Mikrofon komutu: YAREN_VOICE_MIC_CMD → YAREN_MIC_CMD (test) → parec (PipeWire) → arecord (ALSA) → yok. */
export function voiceMicCommand(): string[] | null {
  const override = process.env.YAREN_VOICE_MIC_CMD || process.env.YAREN_MIC_CMD;
  if (override) {
    try {
      const a = JSON.parse(override);
      if (Array.isArray(a) && a.length && a.every((x) => typeof x === "string")) return a as string[];
    } catch {}
    const parts = override.split(/\s+/).filter(Boolean);
    return parts.length ? parts : null;
  }
  if (Bun.which("pw-record")) return ["pw-record", "--target", "alsa_input.pci-0000_00_1f.3.analog-stereo", "--rate", "16000", "--channels", "1", "--format", "s16", "--raw", "-"];
  if (Bun.which("arecord")) return ["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"];
  return null;
}

type Proc = ReturnType<typeof Bun.spawn>;
type Sink = { write(chunk: Uint8Array): number | Promise<number>; end(): number | Promise<number> };

const toWords = (v: unknown): EarWord[] =>
  Array.isArray(v)
    ? v.filter((x) => Array.isArray(x) && x.length >= 2).map((x) => [String(x[0]), Number(x[1]) || 0] as EarWord)
    : [];

/**
 * Tek worker süreci: `seda_worker.py` veya `earlybird_worker.py` stdout'undaki JSON satırlarını
 * olaylara çevirir. `attach(listener)` o an dinleyen oturuma (veya ısıtıcıya) olayları verir;
 * `backlog` hazır (ready) olayını oturum bağlanana kadar tutar.
 */
type WorkerLaunch = {
  engine: EarEngine;
  python: string;
  modelDir: string;
  threads: number;
  mode: string;
};

function launchFor(st: EarStatus): WorkerLaunch | null {
  if (!st.ok || !st.python) return null;
  if (st.engine === "seda") {
    return { engine: "seda", python: st.python, modelDir: sedaModelDir(), threads: sedaThreads(), mode: sedaMode() };
  }
  return { engine: "earlybird", python: st.python, modelDir: earModelDir(), threads: threadsSetting(), mode: "" };
}

class EarWorkerProc {
  readonly proc: Proc;
  readonly exited: Promise<number>;
  readyInfo: { loadMs: number; sr: number; step: number } | null = null;
  dead = false;
  onExit: (() => void) | null = null;
  private listener: ((e: EarEvent) => void) | null = null;
  private backlog: EarEvent[] = [];
  private stderrText = "";
  private stdinEnded = false;

  constructor(launch: WorkerLaunch) {
    const worker = launch.engine === "seda" ? SEDA_WORKER : EAR_WORKER;
    const args =
      launch.engine === "seda"
        ? [
            launch.python,
            worker,
            "--model",
            launch.modelDir,
            "--threads",
            String(launch.threads),
            "--mode",
            launch.mode,
            "--language",
            sttLang(),
          ]
        : [launch.python, worker, "--model", launch.modelDir, "--threads", String(launch.threads), "--language", sttLang()];
    this.proc = Bun.spawn(args, {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.exited = this.proc.exited
      .then((c) => {
        this.dead = true;
        return c;
      })
      .catch(() => {
        this.dead = true;
        return -1;
      });
    this.drainStderr();
    void this.read();
  }

  get stdin(): Sink | undefined {
    return this.proc.stdin as unknown as Sink | undefined;
  }

  attach(listener: (e: EarEvent) => void) {
    this.listener = listener;
    const b = this.backlog;
    this.backlog = [];
    for (const e of b) listener(e);
  }

  detach() {
    this.listener = null;
  }

  kill() {
    if (this.dead) return;
    this.dead = true;
    try {
      this.proc.kill();
    } catch {}
  }

  endStdin() {
    if (this.stdinEnded) return;
    this.stdinEnded = true;
    const sink = this.stdin;
    if (!sink) return;
    try {
      const r = sink.end();
      if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).catch(() => {});
    } catch {}
  }

  private dispatch(e: EarEvent) {
    if (e.ev === "ready") this.readyInfo = { loadMs: e.loadMs, sr: e.sr, step: e.step };
    if (this.listener) {
      try {
        this.listener(e);
      } catch {}
    } else {
      this.backlog.push(e);
    }
  }

  private async read() {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of this.proc.stdout as ReadableStream<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let msg: any;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.ev === "ready") {
            this.dispatch({ ev: "ready", loadMs: Number(msg.loadMs) || 0, sr: Number(msg.sr) || 16000, step: Number(msg.step) || 1280 });
          } else if (msg.ev === "update") {
            this.dispatch({ ev: "update", t: Number(msg.t) || 0, text: String(msg.text ?? ""), words: toWords(msg.words), guess: toWords(msg.guess) });
          } else if (msg.ev === "final") {
            this.dispatch({ ev: "final", t: Number(msg.t) || 0, text: String(msg.text ?? ""), words: toWords(msg.words), guess: toWords(msg.guess) });
          } else if (msg.ev === "error") {
            this.dispatch({ ev: "error", message: String(msg.message ?? "Kulak hatası") });
          }
        }
      }
    } catch {}
    const code = await this.exited;
    const first = this.stderrText
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean);
    this.dispatch({ ev: "error", message: `Kulak kapandı (çıkış ${code ?? "?"}${first ? `: ${first.slice(0, 200)}` : ""})` });
    try {
      this.onExit?.();
    } catch {}
  }

  private drainStderr() {
    const dec = new TextDecoder();
    void (async () => {
      try {
        for await (const chunk of this.proc.stderr as ReadableStream<Uint8Array>) {
          const text = dec.decode(chunk, { stream: true });
          for (const line of text.split(/\r?\n/)) {
            if (line.trim()) console.log(`[ear] worker-error ${line}`);
          }
          if (this.stderrText.length < 4000) this.stderrText += text.slice(0, 2000);
        }
      } catch {}
    })();
  }
}

/* ------------------------------ sıcak worker (önceden yüklenmiş) ------------------------------ */

let warm: EarWorkerProc | null = null;
let warmTimer: ReturnType<typeof setTimeout> | null = null;

function clearWarmTimer() {
  if (warmTimer) {
    clearTimeout(warmTimer);
    warmTimer = null;
  }
}

/** Sıcak worker'ı oturuma ver (havuzdan çıkar). Ölüyse null. */
function takeWarm(): EarWorkerProc | null {
  const w = warm;
  warm = null;
  clearWarmTimer();
  if (!w) return null;
  if (w.dead) {
    w.kill();
    return null;
  }
  w.onExit = null;
  return w;
}

/** Sıcak worker hazır mı (model yüklendi)? */
export function warmEarReady(): boolean {
  return !!warm && !warm.dead && !!warm.readyInfo;
}

/**
 * Bir sonraki dinleme için worker'ı arka planda ısıt: Seda yüklemesi bu CPU'da ~12 sn, Earlybird ~20-30 sn.
 * Daemon açılışında ve ilk oturum bitince otomatik çağrılır; `YAREN_VOICE_PREWARM=0` kapatır.
 * TTL sonra boşta ölür. Motor yoksa (Seda modeli/python yok) sessizce düşülmez; [ear] loguna yazılır.
 */
export function prewarmEar(ttlMs = 10 * 60_000): boolean {
  if (process.env.YAREN_VOICE_PREWARM === "0") return false;
  if (warm && !warm.dead) return true;
  const st = earStatus();
  const launch = launchFor(st);
  if (!launch) {
    logEarUnavailable(st);
    return false;
  }
  clearWarmTimer();
  try {
    const w = new EarWorkerProc(launch);
    warm = w;
    w.onExit = () => {
      if (warm === w) {
        warm = null;
        clearWarmTimer();
      }
    };
    warmTimer = setTimeout(() => {
      if (warm === w) {
        warm = null;
        w.kill();
      }
    }, ttlMs);
    (warmTimer as unknown as { unref?: () => void }).unref?.();
    console.log(`[ear] prewarm engine=${launch.engine}`);
    return true;
  } catch {
    return false;
  }
}

/** Daemon kapanırken: sıcak worker varsa öldür. */
export function stopEar(): void {
  const w = warm;
  warm = null;
  clearWarmTimer();
  if (w) {
    w.onExit = null;
    w.kill();
  }
}

/**
 * Canlı kulak oturumu: worker + mikrofon süreçlerini yönetir.
 * `done` worker `final`/`error` verince (ya da iptal edilince) çözülür.
 */
export class EarSession {
  readonly done: Promise<void>;
  private wp: EarWorkerProc | null = null;
  private mic: Proc | null = null;
  private ended = false;
  private closing = false;
  private closeLogged = false;
  private gotPcm = false;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private micTimer: ReturnType<typeof setTimeout> | null = null;
  private resolveDone!: () => void;
  /** Barge-in ölçümü (yalnızca mikrofon akarken ve TTS konuşurken çalışır). */
  private barge = new BargeDetector();
  private highpass = new HighPassFilter(highPassCutoffHz(), 16000);
  private isTtsSpeaking: () => boolean;
  /** VAD/dil/güven kapısı ayarları (oturum başında ortamdan okunur). */
  private vadThreshold = vadRms();
  private minConfidence = sttMinConfidence();
  private lang = sttLang();
  private maxRms = 0;
  private vadCarry = new Uint8Array(0);
  private speechSeen = false;

  constructor(private onEvent: (e: EarEvent) => void, opts: { isTtsSpeaking?: () => boolean } = {}) {
    this.isTtsSpeaking = opts.isTtsSpeaking ?? (() => false);
    this.done = new Promise((r) => (this.resolveDone = r));
  }

  /** Hâlâ dinliyor mu? (final/error/iptal sonrası false) */
  get active(): boolean {
    return !this.ended;
  }

  start(): { ok: true } | { ok: false; error: string } {
    const st = earStatus();
    if (!st.ok) {
      logEarUnavailable(st);
      const error = [st.reason, st.hint].filter(Boolean).join(" — ");
      this.fail(error);
      return { ok: false, error };
    }
    if (!voiceMicCommand()) {
      const error = "Mikrofon bulunamadı (parec/arecord yok)";
      this.fail(error);
      return { ok: false, error };
    }
    // Sıcak worker varsa al (hazırsa anında; hâlâ yükleniyorsa ready gelene kadar beklenir).
    // Yoksa yeni süreç başlat.
    let wp = takeWarm();
    if (!wp) {
      const launch = launchFor(st);
      if (!launch) {
        const error = [st.reason, st.hint].filter(Boolean).join(" — ");
        this.fail(error);
        return { ok: false, error };
      }
      try {
        wp = new EarWorkerProc(launch);
      } catch (e) {
        const error = `Kulak başlatılamadı: ${(e as Error).message}`;
        this.fail(error);
        return { ok: false, error };
      }
    }
    this.wp = wp;
    audit({ model: st.engine, action: "ses", command: "canlı dinleme", result: "başladı" });
    console.log("[ear] start");

    // Model zaten yüklü değilse yükleme zaman aşımı (yavaş CPU'da ~30 sn sürebilir)
    if (!wp.readyInfo) {
      this.loadTimer = setTimeout(() => {
        if (!this.ended && !this.wp?.readyInfo) this.fail("Kulak modeli yüklenemedi (zaman aşımı)");
      }, 120_000);
    }
    // Mikrofon, model HAZIR olunca açılır (onWorkerEvent → startMic): yükleme sırasındaki ses
    // kuyruğa alınıp gecikmeli metin üretmesin. Sıcak worker'da ready backlog'dan hemen gelir.
    wp.attach((e) => this.onWorkerEvent(e));
    return { ok: true };
  }

  /** Nazik durdurma: mikrofonu kapat → worker kalan sesi çözer → `final` gelir. */
  async finish(): Promise<void> {
    if (this.ended) return this.done;
    if (this.closing) return this.done;
    this.closing = true;
    this.barge.reset();
    this.clearTimers();
    this.killMic();
    // pipeMic döngüsü bitince worker stdin kapanır; yine de emniyet için:
    setTimeout(() => {
      if (this.ended) return;
      this.wp?.endStdin();
      setTimeout(() => {
        if (!this.ended) this.fail("Kulak final vermeden kapandı");
      }, 5000);
    }, 500);
    return this.done;
  }

  /** Sert iptal: bağlantı koptu → süreçleri hemen öldür, `final` bekleme. */
  cancel(): void {
    if (this.ended) return;
    this.ended = true;
    this.logClose("stop");
    this.barge.reset();
    this.clearTimers();
    this.killMic();
    const wp = this.wp;
    this.wp = null;
    if (wp) {
      wp.detach();
      wp.endStdin();
      wp.kill();
    }
    audit({ model: sttEngine(), action: "ses", command: "canlı dinleme", result: "iptal (bağlantı koptu)" });
    this.resolveDone();
  }

  /* ------------------------------ iç işleyiş ------------------------------ */

  private onWorkerEvent(e: EarEvent) {
    if (this.ended) return;
    if (e.ev === "ready") {
      if (this.loadTimer) {
        clearTimeout(this.loadTimer);
        this.loadTimer = null;
      }
      this.emit(e);
      this.startMic();
    } else if (e.ev === "update") {
      // Konuşma eşiğinin altındayken halüsinasyon güncellemelerini yayma.
      if (this.vadThreshold > 0 && !this.speechSeen) return;
      if (isLikelyForeign(e.text, this.lang)) return;
      this.emit(e);
    } else if (e.ev === "final") {
      this.handleFinal(e);
    } else if (e.ev === "error") {
      this.fail(e.message);
    }
  }

  /** Final kapısı: VAD (sessizlik) → dil (Türkçe kilidi) → güven eşiği. */
  private handleFinal(e: Extract<EarEvent, { ev: "final" }>) {
    const rms = this.sessionRms();
    const verdict = checkFinal({
      text: e.text,
      words: e.words,
      rms,
      vadThreshold: this.vadThreshold,
      minConfidence: this.minConfidence,
      lang: this.lang,
    });
    if (verdict.drop) {
      if (verdict.reason === "vad") {
        console.log(`[ear] final suppressed reason=vad rms=${Math.round(rms)} threshold=${this.vadThreshold} text="${e.text}"`);
      } else if (verdict.reason === "language") {
        console.log(`[ear] final suppressed reason=language lang=${this.lang} text="${e.text}"`);
      } else {
        const conf = verdict.confidence === null ? "yok" : verdict.confidence.toFixed(3);
        console.log(`[ear] final suppressed reason=confidence conf=${conf} threshold=${this.minConfidence} text="${e.text}"`);
      }
      this.emit({ ...e, text: "", words: [], guess: [] });
      this.end();
      return;
    }
    this.emit(e);
    this.end();
  }

  private emit(e: EarEvent) {
    if (this.ended && e.ev !== "error") return;
    try {
      this.onEvent(e);
    } catch {}
  }

  private logClose(reason: string) {
    if (this.closeLogged) return;
    this.closeLogged = true;
    console.log(`[ear] close reason=${reason}`);
  }

  private fail(message: string) {
    if (this.ended) return;
    this.ended = true;
    const reason = message.startsWith("Kulak kapandı")
      ? "worker-exit"
      : message.includes("zaman aşımı") || message.includes("final vermeden kapandı") || message.includes("veri akışı yok")
        ? "timeout"
        : "error";
    this.logClose(reason);
    this.barge.reset();
    this.clearTimers();
    this.emit({ ev: "error", message });
    this.killMic();
    const wp = this.wp;
    this.wp = null;
    if (wp) {
      wp.detach();
      wp.endStdin();
      wp.kill();
    }
    audit({ model: sttEngine(), action: "ses", command: "canlı dinleme", result: `hata: ${message}` });
    this.resolveDone();
  }

  private clearTimers() {
    if (this.loadTimer) clearTimeout(this.loadTimer);
    if (this.micTimer) clearTimeout(this.micTimer);
    this.loadTimer = null;
    this.micTimer = null;
  }

  private killMic() {
    const m = this.mic;
    this.mic = null;
    if (m) {
      try {
        m.kill();
      } catch {}
    }
  }

  /** Normal bitiş: `final` alındı → temizle, `done` çöz, sonraki dinleme için ısıt. */
  private end() {
    if (this.ended) return;
    this.ended = true;
    this.logClose(this.closing ? "stop" : "final");
    this.barge.reset();
    this.clearTimers();
    this.killMic();
    const wp = this.wp;
    this.wp = null;
    if (wp) {
      wp.detach();
      wp.endStdin();
      // worker final sonrası kendisi çıkar; çıkmazsa 1.5 sn sonra öldür
      const t = setTimeout(() => wp.kill(), 1500);
      (t as unknown as { unref?: () => void }).unref?.();
    }
    audit({ model: sttEngine(), action: "ses", command: "canlı dinleme", result: "bitti" });
    this.resolveDone();
    // Sonraki basış anında hazır olsun (model yüklemesi yavaş): arka planda yeni worker ısıt.
    if (process.env.YAREN_VOICE_PREWARM !== "0") {
      const t = setTimeout(() => prewarmEar(), 800);
      (t as unknown as { unref?: () => void }).unref?.();
    }
  }

  /** Model hazır olunca mikrofonu aç (16 kHz mono s16le → worker stdin). */
  private startMic() {
    if (this.ended || this.closing || this.mic) return;
    const cmd = voiceMicCommand();
    if (!cmd) {
      this.fail("Mikrofon bulunamadı (parec/arecord yok)");
      return;
    }
    let mic: Proc;
    try {
      mic = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    } catch (e) {
      this.fail(`Mikrofon açılamadı: ${(e as Error).message}`);
      return;
    }
    this.mic = mic;
    this.gotPcm = false;
    this.maxRms = 0;
    this.vadCarry = new Uint8Array(0);
    this.speechSeen = false;
    this.micTimer = setTimeout(() => {
      if (!this.gotPcm && !this.ended) this.fail("Mikrofon bulunamadı: veri akışı yok");
    }, 2500);
    void this.pipeMic(mic);
  }

  /** Mikrofon PCM'ini (s16le bayt) filtrele; filtre kapalıysa aynen döndür. */
  private filterPcm(chunk: Uint8Array): Uint8Array {
    if (!this.highpass.enabled || chunk.length < 2) return chunk;
    const n = Math.floor(chunk.length / 2);
    const src = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const samples = new Int16Array(n);
    for (let i = 0; i < n; i++) samples[i] = src.getInt16(i * 2, true);
    const filtered = this.highpass.process(samples);
    const bytes = new Uint8Array(n * 2 + (chunk.length % 2));
    const dst = new DataView(bytes.buffer);
    for (let i = 0; i < n; i++) dst.setInt16(i * 2, filtered[i], true);
    if (chunk.length % 2) bytes[bytes.length - 1] = chunk[chunk.length - 1];
    return bytes;
  }

  /** Filtrelenmiş PCM'den 30 ms'lik pencerelerin en yüksek RMS'ini izle (VAD). */
  private updateVad(pcm: Uint8Array) {
    if (this.vadThreshold <= 0) {
      this.speechSeen = true;
      return;
    }
    const buf = this.vadCarry.length ? new Uint8Array(this.vadCarry.length + pcm.length) : pcm;
    if (this.vadCarry.length) {
      buf.set(this.vadCarry, 0);
      buf.set(pcm, this.vadCarry.length);
    }
    let off = 0;
    while (buf.length - off >= PCM_WINDOW_BYTES) {
      const rms = pcmRmsS16le(buf.subarray(off, off + PCM_WINDOW_BYTES));
      if (rms > this.maxRms) this.maxRms = rms;
      if (this.maxRms >= this.vadThreshold) this.speechSeen = true;
      off += PCM_WINDOW_BYTES;
    }
    this.vadCarry = buf.slice(off);
  }

  /** Oturum boyunca filtrelenmiş sinyalin en yüksek RMS'i (artık bayt dahil). */
  private sessionRms(): number {
    let rms = this.maxRms;
    if (this.vadCarry.length >= 2) rms = Math.max(rms, pcmRmsS16le(this.vadCarry));
    return rms;
  }

  /** Mikrofon PCM'i → worker stdin (16 kHz mono s16le; 80 ms'lik dilimler worker tarafında bölünür). */
  private async pipeMic(mic: Proc) {
    let carry = new Uint8Array(0);
    try {
      for await (const chunk of mic.stdout as ReadableStream<Uint8Array>) {
        if (this.ended) break;
        if (!this.gotPcm) {
          this.gotPcm = true;
          if (this.micTimer) {
            clearTimeout(this.micTimer);
            this.micTimer = null;
          }
        }
        // High-pass: worker'a ve barge-in/VAD RMS'ine giden sinyal filtrelenmiş olur.
        const pcm = this.filterPcm(chunk);
        this.updateVad(pcm);
        // Barge-in: PCM'i 30 ms pencerelere böl, RMS ölç. Worker'a da aynı filtrelenmiş PCM gider.
        const now = Date.now();
        const speaking = this.isTtsSpeaking();
        this.barge.setTtsSpeaking(speaking, now);
        if (speaking) {
          const buf = carry.length ? new Uint8Array(carry.length + pcm.length) : pcm;
          if (carry.length) {
            buf.set(carry, 0);
            buf.set(pcm, carry.length);
          }
          let off = 0;
          let w = 0;
          while (buf.length - off >= PCM_WINDOW_BYTES) {
            const rms = pcmRmsS16le(buf.subarray(off, off + PCM_WINDOW_BYTES));
            if (this.barge.pushWindow(rms, now + w * BARGE_WINDOW_MS)) this.emit({ ev: "barge" });
            off += PCM_WINDOW_BYTES;
            w++;
          }
          carry = buf.slice(off);
        } else {
          carry = new Uint8Array(0);
        }
        const sink = this.wp?.stdin;
        if (!sink) break;
        try {
          const r = sink.write(pcm);
          if (r && typeof (r as Promise<unknown>).then === "function") await (r as Promise<unknown>);
        } catch {
          break;
        }
      }
    } catch {}
    // Mikrofon aktı bitti (kullanıcı bitirdi ya da kaynak kapandı) → worker'a "ses bitti" de
    if (!this.ended) this.wp?.endStdin();
  }
}
