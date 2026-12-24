/**
 * Tek uygulama logu: ~/.local/share/yaren-linux-dive/logs/yaren.log
 *  - Daemon (bun) ve masaüstü (electron) aynı dosyaya yazar; konsol çıktısı terminalde de kalır.
 *  - audit.log AYRIDIR (izin/eylem denetimi, JSON Lines) ve yerinde bırakılır.
 *  - Sırlar yazılmadan önce redact() ile maskelenir (API anahtarı, Bearer, JWT, ...).
 *  - Dosya 2 MB'ı geçince tek yedekle döndürülür (yaren.log → yaren.log.1), disk şişmez.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR } from "./config";
import { redact } from "./redact";

export const LOG_DIR = join(DATA_DIR, "logs");
export const LOG_PATH = process.env.YAREN_LOG_PATH || join(LOG_DIR, "yaren.log");

const MAX_BYTES = (() => {
  const v = Number(process.env.YAREN_LOG_MAX_BYTES);
  return Number.isFinite(v) && v > 0 ? v : 2_000_000;
})();

const prepared = new Set<string>();

/** Dosya sınırı aştıysa tek yedekle döndürür: yaren.log → yaren.log.1 */
export function rotateIfNeeded(path: string, maxBytes: number = MAX_BYTES): boolean {
  try {
    if (existsSync(path) && statSync(path).size > maxBytes) {
      renameSync(path, `${path}.1`);
      return true;
    }
  } catch { /* döndürme başarısız olsa da log yazımı devam eder (kendini loglayamaz) */ }
  return false;
}

function prepare(path: string) {
  if (prepared.has(path)) return;
  prepared.add(path);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  } catch {
    // log hazırlığı başarısız olsa da uygulama çalışmaya devam eder
  }
  rotateIfNeeded(path);
}

export type LogLevel = "INFO" | "WARN" | "ERROR";

/** Konsol satırındaki baştaki "[kapsam] " önekini kapsam olarak ayırır: "[daemon] x" → {scope:"daemon", message:"x"} */
function splitScope(fallbackScope: string, message: string): { scope: string; message: string } {
  const m = /^\[([^\]\n]{1,40})\]\s*([\s\S]*)$/.exec(message);
  if (m) return { scope: m[1], message: m[2] };
  return { scope: fallbackScope, message };
}

function oneLine(s: string): string {
  return s.replace(/\r?\n/g, "\\n").slice(0, 4000);
}

/** Tek satır log yaz: "2026-12-16T09:00:00.000Z INFO [daemon] mesaj" */
export function logLine(level: LogLevel, scope: string, message: string, path: string = LOG_PATH): void {
  try {
    prepare(path);
    const parts = splitScope(scope, String(message));
    const line = `${new Date().toISOString()} ${level} [${parts.scope}] ${oneLine(redact(parts.message))}\n`;
    appendFileSync(path, line, { encoding: "utf8", mode: 0o600 });
  } catch {
    // diske yazılamazsa uygulama çökmez
  }
}

function fmtArg(a: unknown): string {
  if (typeof a === "string") return a;
  if (a instanceof Error) return a.stack || a.message;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
}

/**
 * console.log/warn/error'ı log dosyasına da yazar (terminal çıktısı aynen korunur).
 * Geri dönen fonksiyon yakalamayı kaldırır (testler için).
 */
export function installLogCapture(scope = "daemon", opts: { mirror?: boolean; path?: string } = {}): () => void {
  const mirror = opts.mirror !== false;
  const path = opts.path;
  const orig = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };
  const hook =
    (level: LogLevel, fn: (...a: unknown[]) => void) =>
    (...args: unknown[]) => {
      logLine(level, scope, args.map(fmtArg).join(" "), path);
      if (mirror) fn(...args);
    };
  console.log = hook("INFO", orig.log) as typeof console.log;
  console.warn = hook("WARN", orig.warn) as typeof console.warn;
  console.error = hook("ERROR", orig.error) as typeof console.error;
  return () => {
    console.log = orig.log as typeof console.log;
    console.warn = orig.warn as typeof console.warn;
    console.error = orig.error as typeof console.error;
  };
}
