// Masaüstü (Electron ana süreç) logu — daemon ile AYNI tek dosyaya yazar:
//   ~/.local/share/yaren-linux-dive/logs/yaren.log
// Daemon'daki packages/daemon/src/logging.ts ile aynı biçim: "ISO-zaman SEVİYE [kapsam] mesaj".
// Sırlar yazılmadan önce maskelenir (redact ile aynı desenler; Electron main TS import edemez).
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const DATA_DIR = process.env.YAREN_DATA_DIR || join(homedir(), ".local/share/yaren-linux-dive");
export const LOG_DIR = join(DATA_DIR, "logs");
export const LOG_PATH = process.env.YAREN_LOG_PATH || join(LOG_DIR, "yaren.log");
const MAX_BYTES = (() => {
  const v = Number(process.env.YAREN_LOG_MAX_BYTES);
  return Number.isFinite(v) && v > 0 ? v : 2_000_000;
})();

const PATTERNS = [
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
  [/\b((?:api[_-]?key|secret|token|passwd|password|parola|şifre|access[_-]?key)\s*[:=]\s*)(["']?)[^\s"']{4,}\2/gi, "$1$2[GİZLİ]$2"],
];

function redact(text) {
  let out = text;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

const prepared = new Set();
function prepare(path) {
  if (prepared.has(path)) return;
  prepared.add(path);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (existsSync(path) && statSync(path).size > MAX_BYTES) renameSync(path, `${path}.1`);
  } catch { /* log dizini hazırlanamazsa uygulama çalışmaya devam eder */ }
}

function splitScope(fallbackScope, message) {
  const m = /^\[([^\]\n]{1,40})\]\s*([\s\S]*)$/.exec(message);
  if (m) return { scope: m[1], message: m[2] };
  return { scope: fallbackScope, message };
}

function fmtArg(a) {
  if (typeof a === "string") return a;
  if (a instanceof Error) return a.stack || a.message;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
}

export function logLine(level, scope, message, path = LOG_PATH) {
  try {
    prepare(path);
    const parts = splitScope(scope, String(message));
    const one = redact(parts.message).replace(/\r?\n/g, "\\n").slice(0, 4000);
    appendFileSync(path, `${new Date().toISOString()} ${level} [${parts.scope}] ${one}\n`, { encoding: "utf8", mode: 0o600 });
  } catch { /* diske yazılamazsa uygulama çökmez */ }
}

/** console.log/warn/error'ı tek log dosyasına da yazar; terminal çıktısı korunur. */
export function installDesktopLog(scope = "desktop") {
  for (const [name, level] of [
    ["log", "INFO"],
    ["warn", "WARN"],
    ["error", "ERROR"],
  ]) {
    const orig = console[name].bind(console);
    console[name] = (...args) => {
      logLine(level, scope, args.map(fmtArg).join(" "));
      orig(...args);
    };
  }
}
