/**
 * Piper TTS — Yaren'in tek ses motoru. eSpeak KULLANILMAZ, fallback YOKTUR.
 *
 * Komut (birebir): piper-tts --model ~/.local/share/piper-voices/tr_TR-dfki-medium.onnx --output_file /tmp/yaren.wav
 *  - Metin stdin'den verilir; çıktı WAV dosyasıdır, paplay/pw-play/aplay ile oynatılır.
 *  - Cevap cümlelere bölünür, TEK kuyruktan sırayla sentezlenir + oynatılır.
 *  - Cümle arası 250 ms duraklama.
 *  - Yeni cevap gelince önceki kuyruk + çalan ses iptal edilir (üst üste bindirme yok).
 *  - Model veya piper-tts yoksa açık hata döner/olay yayınlar; eSpeak'e DÜŞÜLMEZ.
 */
import { existsSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { detectLanguage } from "../../tts/language.ts";
import { isChotuAvailable, speakEnglish } from "../../tts/chotu.ts";

export const PIPER_DEFAULT_MODEL = join(homedir(), ".local/share/piper-voices/tr_TR-dfki-medium.onnx");
/** Dedicated venv (protobuf pinned); the system "piper-tts" is not used. */
export const PIPER_VENV_BIN = join(homedir(), ".local/share/yaren/piper-venv/bin/piper");
export const PIPER_DEFAULT_OUT = "/tmp/yaren.wav";
export const TTS_SENTENCE_PAUSE_MS = 250;
export const TTS_MAX_SENTENCE_CHARS = 420;

export type TtsEmitter = (ev: string, data: unknown) => void;

export type TtsStatus = {
  ok: boolean;
  engine: "piper-tts";
  model: string;
  modelExists: boolean;
  binary: string | null;
  player: string | null;
  output: string;
  error?: string;
  speaking: boolean;
};

export type SpeakResult = { ok: true; id: number; sentences: number; muted?: boolean } | { ok: false; error: string };

export type TtsEchoState = {
  speaking: boolean;
  startedAt: number | null;
  endedAt: number | null;
  lastText: string | null;
};

export type PiperTtsOptions = {
  model?: string;
  outFile?: string;
  piperBin?: string | null;
  player?: string | null;
  pauseMs?: number;
  emit?: TtsEmitter | null;
  env?: Record<string, string | undefined>;
  englishSynth?: (text: string) => Promise<Buffer>;
};

/** Konuşmaya uygun olmayan biçimleri temizle (kod blokları okunmaz; satır sonları cümle sınırı kalır). */
export function stripForSpeech(text: string): string {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*[#>*\-]+[ \t]*/gm, "")
    .replace(/[*_#]+/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Cevabı cümlelere böl: . ! ? … + satır sonu sınırları; çok uzun cümle virgül/boşluktan bölünür. */
export function splitSentences(text: string, maxLen = TTS_MAX_SENTENCE_CHARS): string[] {
  const raw = String(text ?? "").replace(/\r/g, "").trim();
  if (!raw) return [];
  const out: string[] = [];
  for (const rawLine of raw.split(/\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    for (const part of line.split(/(?<=[.!?…])\s+/)) {
      const s = part.trim();
      if (!s) continue;
      if (s.length <= maxLen) {
        out.push(s);
        continue;
      }
      let rest = s;
      while (rest.length > maxLen) {
        let cut = rest.lastIndexOf(", ", maxLen);
        if (cut < maxLen * 0.5) cut = rest.lastIndexOf(" ", maxLen);
        if (cut < 1) cut = maxLen;
        out.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut + 1).trim();
      }
      if (rest) out.push(rest);
    }
  }
  return out.filter((s) => s.replace(/[^\p{L}\p{N}]/gu, "").length > 0);
}

function resolveBin(explicit: string | null | undefined, envName: string, env: Record<string, string | undefined>, candidates: string[]): string | null {
  const pick = (v: string): string | null => {
    if (v.includes("/")) return existsSync(v) ? v : null;
    return Bun.which(v);
  };
  if (explicit !== undefined) return explicit === null ? null : pick(explicit);
  const fromEnv = env[envName]?.trim();
  if (fromEnv) return pick(fromEnv);
  for (const c of candidates) {
    const w = Bun.which(c);
    if (w) return w;
  }
  return null;
}

export class PiperTts {
  private seq = 0;
  private generation = 0;
  private activeId: number | null = null;
  private active: { kill: () => void } | null = null;
  private muted = false;
  private emit: TtsEmitter | null;
  private lastText: string | null = null;
  private startedAt: number | null = null;
  private endedAt: number | null = null;

  constructor(private opts: PiperTtsOptions = {}) {
    this.emit = opts.emit ?? null;
  }

  private env(): Record<string, string | undefined> {
    return this.opts.env ?? process.env;
  }

  setEmitter(e: TtsEmitter | null) {
    this.emit = e;
  }

  setMuted(m: boolean) {
    this.muted = !!m;
    if (this.muted) this.cancel("sessiz");
  }

  isMuted() {
    return this.muted;
  }

  isSpeaking() {
    return this.activeId !== null;
  }

  getEchoState(): TtsEchoState {
    return {
      speaking: this.isSpeaking(),
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      lastText: this.lastText,
    };
  }

  modelPath(): string {
    return this.opts.model ?? this.env().YAREN_PIPER_MODEL ?? PIPER_DEFAULT_MODEL;
  }

  outPath(): string {
    return this.opts.outFile ?? this.env().YAREN_PIPER_OUT ?? PIPER_DEFAULT_OUT;
  }

  pauseMs(): number {
    const raw = this.opts.pauseMs ?? Number(this.env().YAREN_TTS_PAUSE_MS ?? TTS_SENTENCE_PAUSE_MS);
    return Number.isFinite(raw) && raw >= 0 ? raw : TTS_SENTENCE_PAUSE_MS;
  }

  bin(): string | null {
    return resolveBin(this.opts.piperBin, "YAREN_PIPER_BIN", this.env(), [PIPER_VENV_BIN]);
  }

  player(): string | null {
    return resolveBin(this.opts.player, "YAREN_TTS_PLAYER", this.env(), ["paplay", "pw-play", "aplay"]);
  }

  /** Durum: model/binary/oynatıcı eksikse açık hata (eSpeak fallback yok). */
  status(): TtsStatus {
    const model = this.modelPath();
    const binary = this.bin();
    const player = this.player();
    const modelExists = existsSync(model);
    let error: string | undefined;
    if (!modelExists) error = `Piper ses modeli bulunamadı: ${model} (eSpeak'e düşülmez)`;
    else if (!binary) error = "piper-tts komutu bulunamadı (eSpeak'e düşülmez)";
    else if (!player) error = "Ses oynatıcı bulunamadı (paplay/pw-play/aplay)";
    return {
      ok: !error,
      engine: "piper-tts",
      model,
      modelExists,
      binary,
      player,
      output: this.outPath(),
      error,
      speaking: this.activeId !== null,
    };
  }

  private fail(id: number | null, message: string) {
    const was = this.activeId !== null;
    this.active = null;
    this.activeId = null;
    if (was) this.endedAt = Date.now();
    console.error(`[tts] ${message}`);
    this.emit?.("tts:error", { id, message });
  }

  /** İngilizce cümle için WAV üret: test kancası varsa o, yoksa Chotu (yerel). */
  private async englishWav(text: string): Promise<Buffer> {
    if (this.opts.englishSynth) return this.opts.englishSynth(text);
    return Buffer.from(await speakEnglish(text, "af_heart"));
  }

  /** Çalan/kuyruktaki sesi iptal et (süreçleri öldür; yeni cevap gelince çağrılır). */
  cancel(reason = "iptal") {
    const was = this.activeId !== null;
    this.generation++;
    const a = this.active;
    this.active = null;
    this.activeId = null;
    this.endedAt = Date.now();
    if (a) {
      try {
        a.kill();
      } catch { /* süreç zaten kapanmış olabilir */ }
    }
    if (was) this.emit?.("tts:cancel", { reason });
  }

  /**
   * Metni cümlelere bölüp tek kuyrukta okur. Yeni çağrı önceki sesi iptal eder.
   * Model/komut yoksa hata döner (eSpeak'e düşülmez).
   */
  speak(text: string): SpeakResult {
    if (this.muted) return { ok: true, id: 0, sentences: 0, muted: true };
    const sentences = splitSentences(stripForSpeech(text));
    if (!sentences.length) return { ok: false, error: "Metin boş" };
    const hasTr = sentences.some((s) => detectLanguage(s) !== "en");
    const hasEn = sentences.some((s) => detectLanguage(s) === "en");
    if (hasTr) {
      const st = this.status();
      if (!st.ok) {
        this.fail(null, st.error ?? "Piper hazır değil");
        return { ok: false, error: st.error ?? "Piper hazır değil" };
      }
    }
    if (hasEn && !this.opts.englishSynth && !isChotuAvailable()) {
      const msg = "Chotu ses modeli bulunamadı (eSpeak'e düşülmez)";
      this.fail(null, msg);
      return { ok: false, error: msg };
    }
    if (!this.player()) {
      const msg = "Ses oynatıcı bulunamadı (paplay/pw-play/aplay)";
      this.fail(null, msg);
      return { ok: false, error: msg };
    }
    this.cancel("yeni cevap"); // eski ses iptal — üst üste bindirme yok
    const id = ++this.seq;
    const gen = ++this.generation;
    this.lastText = text;
    this.startedAt = Date.now();
    this.endedAt = null;
    this.activeId = id;
    this.emit?.("tts:start", { id, sentences: sentences.length });
    void this.run(id, gen, sentences).catch((e) => this.fail(id, String((e as Error)?.message ?? e)));
    return { ok: true, id, sentences: sentences.length };
  }

  private async run(id: number, gen: number, sentences: string[]) {
    const st = this.status();
    const bin = st.binary ?? "";
    const player = this.player()!;
    const model = st.model;
    const out = st.output;
    const childEnv = Object.fromEntries(Object.entries(this.env()).filter(([, v]) => typeof v === "string")) as Record<string, string>;
    for (let i = 0; i < sentences.length; i++) {
      if (gen !== this.generation) return;
      // 1) Sentez: İngilizce -> Chotu WAV, Türkçe -> piper-tts; çıktı aynı <out> dosyası
      if (detectLanguage(sentences[i]) === "en") {
        let wav: Buffer;
        try {
          wav = await this.englishWav(sentences[i]);
        } catch (e) {
          if (gen !== this.generation) return;
          this.fail(id, String((e as Error)?.message ?? e));
          return;
        }
        if (gen !== this.generation) return;
        try {
          writeFileSync(out, wav);
        } catch (e) {
          this.fail(id, `Chotu ses dosyası yazılamadı: ${String((e as Error)?.message ?? e)}`);
          return;
        }
      } else {
        const synth = Bun.spawn([bin, "--model", model, "--output_file", out], {
          stdin: "pipe",
          stdout: "ignore",
          stderr: "pipe",
          env: childEnv,
        });
        this.active = { kill: () => { try { synth.kill("SIGKILL"); } catch { /* süreç zaten kapanmış olabilir */ } } };
        try {
          synth.stdin.write(sentences[i] + "\n");
          synth.stdin.end();
        } catch { /* piper erken kapandıysa yazma başarısız olabilir */ }
        const code = await synth.exited;
        if (gen !== this.generation) return;
        let size = 0;
        try {
          size = existsSync(out) ? statSync(out).size : 0;
        } catch { /* dosya yoksa boyut 0 kalır */ }
        if (code !== 0 || size < 100) {
          const err = await new Response(synth.stderr as ReadableStream<Uint8Array>).text().catch(() => "");
          this.fail(id, `piper-tts hatası (kod ${code}): ${err.trim().slice(0, 300) || "çıktı yok"}`);
          return;
        }
      }
      // 2) Oynat: tek kuyruk — önceki cümle bitmeden sonraki başlamaz
      this.emit?.("tts:sentence", { id, index: i, total: sentences.length });
      const play = Bun.spawn([player, out], { stdout: "ignore", stderr: "ignore", env: childEnv });
      this.active = { kill: () => { try { play.kill("SIGKILL"); } catch { /* süreç zaten kapanmış olabilir */ } } };
      await play.exited;
      if (gen !== this.generation) return;
      // 3) Cümle arası 250 ms duraklama (son cümleden sonra bekleme yok)
      if (i < sentences.length - 1) {
        await Bun.sleep(this.pauseMs());
        if (gen !== this.generation) return;
      }
    }
    this.active = null;
    this.activeId = null;
    if (gen === this.generation) {
      this.endedAt = Date.now();
      this.emit?.("tts:done", { id, sentences: sentences.length });
    }
  }
}

/** Varsayılan tekil kuyruk (daemon genelinde tek ses — üst üste bindirme olmaz). */
export const tts = new PiperTts();

export const ttsStatus = (): TtsStatus => tts.status();
export const speakTts = (text: string): SpeakResult => tts.speak(text);
export const cancelTts = (reason?: string) => tts.cancel(reason);
export const getEchoState = (): TtsEchoState => tts.getEchoState();
export const setTtsEmitter = (e: TtsEmitter | null) => tts.setEmitter(e);
export const setTtsMuted = (m: boolean) => tts.setMuted(m);
