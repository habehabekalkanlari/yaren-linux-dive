/**
 * One entry point for speech: Turkish -> Piper (packages/daemon/src/tts.ts),
 * English -> Chotu WAV played through the very same player Piper uses.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectLanguage } from "./language.ts";
import { speakEnglish } from "./chotu.ts";
import { tts, speakTts, type SpeakResult } from "../daemon/src/tts.ts";

let seq = 0;

/** Plays a WAV with Piper's own player: tts.player() -> YAREN_TTS_PLAYER, else paplay/pw-play/aplay. */
export async function playWav(buffer: Buffer): Promise<void> {
  const player = tts.player();
  if (!player) throw new Error("Ses oynatıcı bulunamadı (paplay/pw-play/aplay)");
  const dir = mkdtempSync(join(tmpdir(), "yaren-chotu-"));
  const file = join(dir, "en.wav");
  try {
    writeFileSync(file, buffer);
    const play = Bun.spawn([player, file], { stdout: "ignore", stderr: "pipe" });
    const code = await play.exited;
    if (code !== 0) {
      const err = await new Response(play.stderr as ReadableStream<Uint8Array>).text().catch(() => "");
      throw new Error(`ses oynatma hatası (kod ${code}): ${err.trim().slice(0, 200) || "çıktı yok"}`);
    }
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch { /* geçici dizin zaten silinmiş olabilir */ }
  }
}

/** English -> Chotu + playWav; Turkish -> Piper's own queue. Both return SpeakResult. */
export async function speak(text: string): Promise<SpeakResult> {
  if (detectLanguage(text) !== "en") return speakTts(text);
  const id = ++seq;
  try {
    await playWav(Buffer.from(await speakEnglish(text, "af_heart")));
    return { ok: true, id, sentences: 1 };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
}

