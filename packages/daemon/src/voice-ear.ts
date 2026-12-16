import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { audit } from "./audit";
import { DATA_DIR } from "./config";

/**
 * Yaren'in yerel kulağı — Earlybird-29M (MIT, Moonshine streaming) ile CANLI konuşma → metin.
 *
 * - Ses bu makineden ÇIKMAZ: model `packages/daemon/src/voice/model/` içinden yüklenir, ağ yok.
 * - Python ortamı: `<veri>/voice/venv` (torch CPU, transformers>=5, numpy, safetensors);
 *   kurulum: `bash packages/daemon/src/voice/setup-venv.sh`.
 * - Akış: daemon mikrofonu (parec → arecord; 16 kHz mono s16le) → `earlybird_worker.py` stdin →
 *   stdout JSON satırları (ready / update / final / error) → SSE (`POST /voice/ear/stream`).
 * - Model yüklemesi bu CPU'da ~20-30 sn sürer: bir oturum bitince worker arka planda yeniden ısıtılır
 *   (`prewarmEar`, TTL 10 dk; `YAREN_VOICE_PREWARM=0` kapatır), sonraki basış anında hazırdır.
 * - Dinleme yalnızca kullanıcı başlatınca olur. Durdurunca (`POST /voice/ear/stop`) mikrofon
 *   kapanır, worker kalan sesi çözüp `final` yollar. Bağlantı kesilirse süreçler öldürülür.
 * - Model / venv / mikrofon yoksa açıkça söylenir; metin UYDURULMAZ.
 */

export type EarStatus = {
  ok: boolean;
  engine: "earlybird";
  model: string;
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
  | { ev: "error"; message: string };

const VOICE_SRC = join(import.meta.dir, "voice");
export const EAR_WORKER = join(VOICE_SRC, "earlybird_worker.py");
export const EAR_MODEL = join(VOICE_SRC, "model");
export const EAR_VENV = join(DATA_DIR, "voice", "venv");
export const EAR_SETUP = "bash packages/daemon/src/voice/setup-venv.sh";
const MODEL_FILES = ["config.json", "tokenizer.json", "earlybird.safetensors"];
const PY_DEPS = ["torch", "transformers", "numpy", "safetensors"];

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

export function earStatus(): EarStatus {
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
  if (Bun.which("parec")) return ["parec", "--raw", "--format=s16le", "--rate=16000", "--channels=1"];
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
 * Tek worker süreci: `earlybird_worker.py` stdout'undaki JSON satırlarını olaylara çevirir.
 * `attach(listener)` o an dinleyen oturuma (veya ısıtıcıya) olayları verir; `backlog` hazır
 * (ready) olayını oturum bağlanana kadar tutar.
 */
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

  constructor(python: string, modelDir: string, threads: number) {
    this.proc = Bun.spawn([python, EAR_WORKER, "--model", modelDir, "--threads", String(threads)], {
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
          if (this.stderrText.length < 4000) this.stderrText += dec.decode(chunk, { stream: true }).slice(0, 2000);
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
 * Bir sonraki dinleme için worker'ı arka planda ısıt: model yüklemesi bu CPU'da ~20-30 sn sürer.
 * İlk oturum bitince otomatik çağrılır; `YAREN_VOICE_PREWARM=0` kapatır. TTL sonra boşta ölür.
 */
export function prewarmEar(ttlMs = 10 * 60_000): boolean {
  if (process.env.YAREN_VOICE_PREWARM === "0") return false;
  if (warm && !warm.dead) return true;
  const st = earStatus();
  if (!st.ok || !st.python) return false;
  clearWarmTimer();
  try {
    const w = new EarWorkerProc(st.python, earModelDir(), threadsSetting());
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
  private gotPcm = false;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private micTimer: ReturnType<typeof setTimeout> | null = null;
  private resolveDone!: () => void;

  constructor(private onEvent: (e: EarEvent) => void) {
    this.done = new Promise((r) => (this.resolveDone = r));
  }

  /** Hâlâ dinliyor mu? (final/error/iptal sonrası false) */
  get active(): boolean {
    return !this.ended;
  }

  start(): { ok: true } | { ok: false; error: string } {
    const st = earStatus();
    if (!st.ok) {
      const error = [st.reason, st.hint].filter(Boolean).join(" — ");
      this.fail(error);
      return { ok: false, error };
    }
    if (!voiceMicCommand()) {
      const error = "Mikrofon bulunamadı (parec/arecord yok)";
      this.fail(error);
      return { ok: false, error };
    }
    // Sıcak worker varsa al (anında hazır); yoksa yeni süreç başlat.
    let wp = takeWarm();
    if (!wp) {
      try {
        wp = new EarWorkerProc(st.python!, earModelDir(), threadsSetting());
      } catch (e) {
        const error = `Kulak başlatılamadı: ${(e as Error).message}`;
        this.fail(error);
        return { ok: false, error };
      }
    }
    this.wp = wp;
    audit({ model: "earlybird", action: "ses", command: "canlı dinleme", result: "başladı" });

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
    this.clearTimers();
    this.killMic();
    const wp = this.wp;
    this.wp = null;
    if (wp) {
      wp.detach();
      wp.endStdin();
      wp.kill();
    }
    audit({ model: "earlybird", action: "ses", command: "canlı dinleme", result: "iptal (bağlantı koptu)" });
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
      this.emit(e);
    } else if (e.ev === "final") {
      this.emit(e);
      this.end();
    } else {
      this.fail(e.message);
    }
  }

  private emit(e: EarEvent) {
    if (this.ended && e.ev !== "error") return;
    try {
      this.onEvent(e);
    } catch {}
  }

  private fail(message: string) {
    if (this.ended) return;
    this.ended = true;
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
    audit({ model: "earlybird", action: "ses", command: "canlı dinleme", result: `hata: ${message}` });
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
    audit({ model: "earlybird", action: "ses", command: "canlı dinleme", result: "bitti" });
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
    this.micTimer = setTimeout(() => {
      if (!this.gotPcm && !this.ended) this.fail("Mikrofon bulunamadı: veri akışı yok");
    }, 2500);
    void this.pipeMic(mic);
  }

  /** Mikrofon PCM'i → worker stdin (16 kHz mono s16le; 80 ms'lik dilimler worker tarafında bölünür). */
  private async pipeMic(mic: Proc) {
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
        const sink = this.wp?.stdin;
        if (!sink) break;
        try {
          const r = sink.write(chunk);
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
