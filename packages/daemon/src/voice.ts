import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DATA_DIR } from "./config";
import { run } from "./desktop";
import { sttLang } from "./stt-guard";
import { isSkillEnabled, matchSkill, runSkill } from "./skills/registry";
import "./skills/briefing";
import type { SkillResult } from "./skills/types";

/**
 * Sesli komut — %100 yerel (whisper.cpp). Ses bu makineden çıkmaz.
 * Mikrofon kaydını UI (tarayıcı izni ile) yapar, buraya WAV/WebM gönderir.
 * whisper-cli veya model yoksa açıkça söylenir; metin UYDURULMAZ.
 */
const MODEL_DIRS = [join(DATA_DIR, "whisper"), join(homedir(), ".local/share/whisper.cpp"), "/usr/share/whisper.cpp/models", "/usr/share/whisper-cpp/models"];

export function findWhisper() {
  const bin = process.env.YAREN_WHISPER_BIN || ["whisper-cli", "whisper-cpp", "whisper"].map((b) => Bun.which(b)).find(Boolean) || null;
  let model: string | null = process.env.YAREN_WHISPER_MODEL || null;
  if (!model) {
    for (const d of MODEL_DIRS) {
      if (!existsSync(d)) continue;
      const f = readdirSync(d)
        .filter((x) => /^ggml-.*\.bin$/.test(x))
        .sort((a, b) => rank(a) - rank(b))[0];
      if (f) {
        model = join(d, f);
        break;
      }
    }
  }
  return { bin, model };
}
// küçük çok dilli modeller önce (düşük RAM); .en modelleri Türkçe bilmez → en sona
const rank = (f: string) => (f.includes(".en") ? 100 : 0) + ["tiny", "base", "small", "medium", "large"].findIndex((s) => f.includes(s));

export function voiceStatus() {
  const { bin, model } = findWhisper();
  if (!bin) return { ok: false, reason: "Yerel konuşma tanıma yok (whisper.cpp kurulu değil)", hint: "sudo pacman -S whisper-cpp" };
  if (!model)
    return {
      ok: false,
      reason: "whisper modeli bulunamadı",
      hint: `ggml-base.bin dosyasını ${join(DATA_DIR, "whisper")}/ içine koy`,
    };
  return { ok: true, bin, model: model.split("/").pop() };
}

export async function transcribe(audio: Uint8Array, mime: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const st = voiceStatus();
  if (!st.ok) return { ok: false, error: `${st.reason}. ${st.hint}` };
  const { bin, model } = findWhisper();
  if (audio.byteLength < 2000) return { ok: false, error: "Ses kaydı çok kısa ya da boş" };
  if (audio.byteLength > 20 * 1024 * 1024) return { ok: false, error: "Ses kaydı çok büyük" };
  const dir = mkdtempSync(join(tmpdir(), "yaren-voice-"));
  try {
    const src = join(dir, mime.includes("wav") ? "in.wav" : "in.webm");
    const wav = join(dir, "in16k.wav");
    writeFileSync(src, audio);
    const conv = await run(["ffmpeg", "-v", "error", "-y", "-i", src, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav], { timeoutMs: 20_000 });
    if (conv.code !== 0) return { ok: false, error: `Ses çözülemedi: ${conv.stderr.slice(0, 200)}` };
    const r = await run([bin!, "-m", model!, "-l", sttLang(), "-nt", "-np", "-f", wav], { timeoutMs: 60_000 });
    if (r.code !== 0) return { ok: false, error: `whisper hata (${r.code}): ${r.stderr.slice(0, 200)}` };
    const text = r.stdout
      .split("\n")
      .map((l) => l.replace(/^\[[^\]]*\]\s*/, "").trim())
      .filter(Boolean)
      .join(" ")
      .trim();
    if (!text || /^\[(BLANK_AUDIO|SESSİZLİK|Müzik)\]$/i.test(text)) return { ok: false, error: "Konuşma algılanmadı" };
    return { ok: true, text };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** "Yaren, şunu aç" / "yaran şunu aç" → "şunu aç" (uyandırma kelimesi yalnızca cümle başında atılır). */
export function stripWakeWord(t: string) {
  return t.replace(/^\s*(hey\s+)?(?:yaren|yaran)[\s,.:!-]*/i, "").trim();
}

export type VoiceSkillOutcome =
  | { matched: false }
  | { matched: true; enabled: false; skillId: string }
  | { matched: true; enabled: true; skillId: string; result: SkillResult }
  | { matched: true; enabled: true; skillId: string; error: string };

/**
 * Sesli final metnini skill'e eşler ve izin kapısından geçirerek çalıştırır.
 * Kapalı skill'de run çağrılmaz; çağıran normal akışa devam eder.
 */
export async function matchAndRunSkill(
  text: string,
  opts: { now?: Date; fetch?: typeof fetch; approved?: boolean } = {},
): Promise<VoiceSkillOutcome> {
  const skill = matchSkill(text);
  if (!skill) return { matched: false };
  if (!isSkillEnabled(skill)) return { matched: true, enabled: false, skillId: skill.id };
  try {
    const result = await runSkill(skill.id, {
      now: opts.now ?? new Date(),
      fetch: opts.fetch ?? globalThis.fetch,
      approved: opts.approved,
    });
    return { matched: true, enabled: true, skillId: skill.id, result };
  } catch (e) {
    return { matched: true, enabled: true, skillId: skill.id, error: (e as Error).message };
  }
}
