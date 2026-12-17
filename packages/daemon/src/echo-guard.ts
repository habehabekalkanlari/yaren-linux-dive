/**
 * STT yankı koruması (echo guard).
 * TTS'in kendi sesi mikrofona geri dönüp transcript olarak yakalandığında,
 * bu transcript'i kullanıcı mesajı saymadan önce eleyen saf karar fonksiyonu.
 */

export type EchoGuardInput = {
  now: number;
  transcript: string;
  ttsSpeaking: boolean;
  ttsStartedAt: number | null;
  ttsEndedAt: number | null;
  bargeAt: number | null;
  lastTtsText: string | null;
};

export type EchoGuardResult = { drop: boolean; reason?: string };

const SIMILARITY_THRESHOLD = 0.6;
const SIMILAR_WINDOW_MS = 3000;
const BARGE_GRACE_WINDOW_MS = 5000;
export const DEFAULT_ECHO_GRACE_MS = 800;

/** Küçük harfe çevir, noktalamayı at, Türkçe karakterleri koru ve kelimelere böl. */
export function normalizeWords(text: string | null | undefined): string[] {
  if (!text) return [];
  const cleaned = text
    .normalize("NFC")
    .toLocaleLowerCase("tr")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return cleaned ? cleaned.split(/\s+/) : [];
}

/** İki metin arasındaki kelime örtüşmesi: |A ∩ B| / min(|A|, |B|). */
export function wordOverlap(a: string, b: string): number {
  const wa = new Set(normalizeWords(a));
  const wb = new Set(normalizeWords(b));
  if (wa.size === 0 || wb.size === 0) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return common / Math.min(wa.size, wb.size);
}

/**
 * Transcript düşürülmeli mi? Kurallar sırayla uygulanır:
 * a) Benzerlik: son TTS metnine >= 0.6 kelime örtüşmesi + TTS konuşuyor ya da biteli < 3 sn.
 * b) TTS konuşuyor ve bu TTS için barge-in yok.
 * c) TTS biteli graceMs dolmadı ve yakın zamanda (<= 5 sn) barge-in yok.
 * d) Aksi halde geçir.
 */
export function shouldDropTranscript(
  input: EchoGuardInput,
  graceMs: number = DEFAULT_ECHO_GRACE_MS,
): EchoGuardResult {
  const { now, transcript, ttsSpeaking, ttsStartedAt, ttsEndedAt, bargeAt, lastTtsText } = input;

  // a) Benzerlik (en az 2 kelimelik transcript; tek kelime benzerlikten düşmez)
  const ttsEndedRecently = ttsEndedAt !== null && now - ttsEndedAt < SIMILAR_WINDOW_MS;
  const transcriptWordCount = normalizeWords(transcript).length;
  if (lastTtsText && transcriptWordCount >= 2 && (ttsSpeaking || ttsEndedRecently)) {
    if (wordOverlap(transcript, lastTtsText) >= SIMILARITY_THRESHOLD) {
      return { drop: true, reason: "similar" };
    }
  }

  // b) TTS konuşuyor ve barge-in yok
  const bargeForCurrentTts =
    bargeAt !== null && (ttsStartedAt === null || bargeAt >= ttsStartedAt);
  if (ttsSpeaking && !bargeForCurrentTts) {
    return { drop: true, reason: "tts-speaking" };
  }

  // c) Grace süresi, yakın barge-in yoksa
  const inGrace = ttsEndedAt !== null && now - ttsEndedAt < graceMs;
  const recentBarge = bargeAt !== null && now - bargeAt <= BARGE_GRACE_WINDOW_MS;
  if (inGrace && !recentBarge) {
    return { drop: true, reason: "grace" };
  }

  // d) Geçir
  return { drop: false };
}
