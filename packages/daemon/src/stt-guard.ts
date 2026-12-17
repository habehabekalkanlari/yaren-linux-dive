/**
 * STT dil ayarı, VAD (konuşma eşiği) ve final güven/language kapısı.
 * Saf yardımcılar: ortam değişkenleriyle ezilebilir, test edilebilir.
 */

export const DEFAULT_STT_LANG = "tr";
/** Barge-in eşiğiyle tutarlı varsayılan konuşma RMS eşiği (0 = kapalı). */
export const DEFAULT_VAD_RMS = 400;
/** Final için ortalama kelime güveni alt sınırı (0 = kapalı). */
export const DEFAULT_STT_MIN_CONF = 0.3;

export type EarWordLike = [string, number];

/** STT dili: YAREN_STT_LANG (varsayılan "tr"). Geçersiz değer "tr"ye döner. */
export function sttLang(): string {
  const raw = process.env.YAREN_STT_LANG;
  if (raw === undefined || raw.trim() === "") return DEFAULT_STT_LANG;
  const v = raw.trim();
  return /^(auto|[a-zA-Z]{2,3}(-[a-zA-Z0-9]+)?)$/.test(v) ? v.toLowerCase() : DEFAULT_STT_LANG;
}

/** Konuşma RMS eşiği: YAREN_VAD_RMS (varsayılan 400, 0 = kapalı). */
export function vadRms(): number {
  const raw = process.env.YAREN_VAD_RMS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_VAD_RMS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_VAD_RMS;
}

/** Final güven eşiği: YAREN_STT_MIN_CONF (varsayılan 0.3, 0 = kapalı). */
export function sttMinConfidence(): number {
  const raw = process.env.YAREN_STT_MIN_CONF;
  if (raw === undefined || raw.trim() === "") return DEFAULT_STT_MIN_CONF;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1) : DEFAULT_STT_MIN_CONF;
}

/** Kelime güvenlerinin ortalaması; model skor vermediyse null (uydurma skor yok). */
export function finalConfidence(words: EarWordLike[]): number | null {
  const vals = words.map((w) => Number(w[1])).filter((n) => Number.isFinite(n) && n >= 0);
  if (!vals.length) return null;
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.max(0, Math.min(1, avg));
}

const TURKISH_CHARS = /[çğıöşü]/;
const NON_TURKISH_LETTERS = /[qwx]/;

const TURKISH_WORDS = new Set(
  [
    "yaren", "abi", "merhaba", "selam", "tamam", "peki", "olur", "olsun", "evet", "hayır", "hayir",
    "nasıl", "nasil", "neden", "niçin", "nicin", "için", "icin", "değil", "degil", "lütfen", "lutfen",
    "teşekkür", "tesekkur", "sağol", "sagol", "bir", "bu", "şu", "su", "ve", "ile", "mi", "mı", "mu", "mü",
    "ne", "kaç", "kac", "var", "yok", "aç", "ac", "kapat", "kapa", "göster", "goster", "yaz", "oku",
    "çalıştır", "calistir", "dur", "durdur", "başlat", "baslat", "iptal", "kaydet", "sil", "yenile",
    "bul", "ara", "git", "gel", "bak", "dinle", "söyle", "soyle", "anlat", "hatırlat", "hatirlat",
    "zamanla", "kur", "kaldır", "kaldir", "değiştir", "degistir", "düzenle", "duzenle", "kopyala",
    "yapıştır", "yapistir", "kes", "geri", "ileri", "yukarı", "yukari", "aşağı", "asagi", "sol", "sağ",
    "sag", "büyük", "buyuk", "küçük", "kucuk", "hızlı", "hizli", "yavaş", "yavas", "açık", "acik",
    "kapalı", "kapali", "başla", "basla", "bitir", "devam", "al", "tut", "not", "yap", "et", "ver",
    "terminal", "terminali", "dosya", "dosyayı", "dosyayi", "ekran", "ekranı", "ekrani", "resim",
    "müzik", "muzik", "ses", "sesi", "artır", "artir", "azalt", "masa", "pencere", "pencereyi",
    "uygulama", "uygulamayı", "uygulamayi", "ayar", "ayarlar", "kapat", "kapatır", "açar", "acar",
  ].map((w) => w.toLocaleLowerCase("tr")),
);

const TURKISH_SUFFIXES = [
  "lar", "ler", "ları", "leri", "ların", "lerin", "lara", "lere", "dan", "den", "tan", "ten",
  "da", "de", "ta", "te", "ın", "in", "un", "ün", "ı", "i", "u", "ü", "yor", "iyor", "ıyor",
  "uyor", "üyor", "mek", "mak", "ma", "me", "dı", "di", "du", "dü", "mış", "miş", "muş", "müş",
  "acak", "ecek", "sı", "si", "su", "sü", "nı", "ni", "nu", "nü", "ya", "ye", "yı", "yi", "yu", "yü",
];

const ENGLISH_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "than", "so", "because", "as", "of", "to",
  "in", "on", "at", "for", "with", "from", "by", "about", "over", "under", "up", "down", "out",
  "off", "into", "onto", "is", "are", "was", "were", "be", "been", "being", "am", "do", "does",
  "did", "have", "has", "had", "will", "would", "shall", "should", "can", "could", "may", "might",
  "must", "not", "no", "yes", "this", "that", "these", "those", "it", "its", "he", "she", "him",
  "her", "his", "they", "them", "their", "we", "us", "our", "you", "your", "i", "me", "my",
  "what", "which", "who", "whom", "whose", "when", "where", "why", "how", "there", "here", "way",
  "minimal", "meadowway", "hello", "world", "please", "thanks", "thank", "open", "close", "play",
  "stop", "start", "show", "file", "screen", "music", "sound", "volume", "computer", "system",
  "read", "write", "delete", "save", "search", "find", "go", "come", "look", "listen", "tell",
  "say", "help", "cancel", "confirm", "okay",
]);

function lowerTr(text: string): string {
  return text.replace(/İ/g, "i").replace(/I/g, "ı").toLocaleLowerCase("tr");
}

function hasTurkishEvidence(words: string[]): boolean {
  return words.some(
    (w) =>
      TURKISH_WORDS.has(w) ||
      TURKISH_SUFFIXES.some((s) => w.length > s.length + 1 && w.endsWith(s)),
  );
}

/**
 * Çıktı, Türkçe dil kilidi açıkken (lang=tr) belirgin biçimde yabancı/İngilizce mi?
 * Muhafazakâr: Türkçe karakter, Türkçe kelime veya Türkçe ek varsa dokunmaz.
 */
export function isLikelyForeign(text: string, lang: string): boolean {
  if (!/^tr\b/i.test(lang.trim())) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const lower = lowerTr(trimmed);
  if (TURKISH_CHARS.test(lower)) return false;
  const words = lower.split(/[^a-z0-9]+/u).filter(Boolean);
  if (!words.length) return false;
  // w/q/x Türkçe alfabede yok: "Not a way out of", "Meadowway" gibi çıktıları yakalar.
  if (NON_TURKISH_LETTERS.test(lower)) return true;
  if (hasTurkishEvidence(words)) return false;
  if (words.some((w) => ENGLISH_WORDS.has(w))) return true;
  return false;
}

export type FinalCheckInput = {
  text: string;
  words: EarWordLike[];
  /** Oturum boyunca filtrelenmiş sinyalin en yüksek 30 ms pencere RMS'i. */
  rms: number;
  vadThreshold: number;
  minConfidence: number;
  lang: string;
};

export type FinalCheckResult = {
  drop: boolean;
  reason?: "vad" | "language" | "confidence";
  confidence: number | null;
};

/** Final kapısı: sırayla VAD → dil → güven. Skor yoksa güven kuralı uygulanmaz. */
export function checkFinal(input: FinalCheckInput): FinalCheckResult {
  const confidence = finalConfidence(input.words);
  if (input.vadThreshold > 0 && input.rms < input.vadThreshold) {
    return { drop: true, reason: "vad", confidence };
  }
  if (input.text.trim() && isLikelyForeign(input.text, input.lang)) {
    return { drop: true, reason: "language", confidence };
  }
  if (confidence !== null && input.minConfidence > 0 && confidence < input.minConfidence) {
    return { drop: true, reason: "confidence", confidence };
  }
  return { drop: false, confidence };
}
