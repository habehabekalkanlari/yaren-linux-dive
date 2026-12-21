/**
 * Text -> language, for picking the offline voice: 'tr' goes to Piper (tr_TR-dfki-medium),
 * 'en' goes to Chotu. No dependencies, no stats, deterministic.
 */

const TURKISH_CHARS = "çğıİöşüÇĞÖŞÜ";

const TURKISH_WORDS = [
  "merhaba",
  "efendim",
  "dinliyorum",
  "nasıl",
  "evet",
  "hayır",
  "tamam",
  "neden",
  "için",
  "değil",
];

/** Lowercases the Turkish way: "I" -> "ı", "İ" -> "i", so "NASIL" matches "nasıl". */
function lowerTr(text: string): string {
  return text.replace(/İ/g, "i").replace(/I/g, "ı").toLowerCase();
}

/** Yaren's default is Turkish: empty, very short ("ok", "ab") or a bare "abi" go to Piper. */
export function detectLanguage(text: string): "tr" | "en" {
  const trimmed = text.trim();
  if (trimmed === "") return "tr";
  if (trimmed.length <= 3) return "tr";
  if (lowerTr(trimmed) === "abi") return "tr";
  for (const ch of text) if (TURKISH_CHARS.includes(ch)) return "tr";
  const words = lowerTr(text)
    .split(/[^a-zçğıöşü]+/u)
    .filter(Boolean);
  for (const w of words) if (TURKISH_WORDS.includes(w)) return "tr";
  return "en";
}

