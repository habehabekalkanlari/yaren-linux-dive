/** Sırları maskeleme. Audit, chat kaydı ve log'a giden her metin buradan geçer. */
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[GİZLİ:özel-anahtar]"],
  [/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}/g, "[GİZLİ]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[GİZLİ]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[GİZLİ]"],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, "[GİZLİ]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[GİZLİ]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[GİZLİ]"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[GİZLİ]"],
  [/\bhf_[A-Za-z0-9]{20,}/g, "[GİZLİ]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[GİZLİ:jwt]"],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[GİZLİ]"],
  [
    /\b((?:api[_-]?key|secret|token|passwd|password|parola|şifre|access[_-]?key)\s*[:=]\s*)(["']?)[^\s"']{4,}\2/gi,
    "$1$2[GİZLİ]$2",
  ],
];

/** Bilinen gerçek sırlar (ör. .env'deki API anahtarı) — biçimi ne olursa olsun birebir maskelenir. */
const known = new Set<string>();
export function registerSecret(s: string | null | undefined) {
  if (s && s.length >= 6) known.add(s);
}

/** Gizli bilgi varlığı kontrolü için tek kaynak desenleri (memory.ts ve diğer reddetme kontrolleri). */
export const SECRET_DETECT_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{6,}/,
  /\bgh[pousr]_[A-Za-z0-9]{6,}/,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/,
  /\bglpat-[A-Za-z0-9_-]{12,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{8,}/,
  /\bhf_[A-Za-z0-9]{16,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/,
];

export function containsSecret(text: string): boolean {
  const s = String(text ?? "");
  for (const k of known) if (s.includes(k)) return true;
  return SECRET_DETECT_PATTERNS.some((re) => re.test(s));
}

export function redact(text: string): string {
  if (!text) return text;
  let out = text;
  for (const s of known) out = out.split(s).join("[GİZLİ]");
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}
