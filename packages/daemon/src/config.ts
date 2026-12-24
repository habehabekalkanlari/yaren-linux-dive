import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

const HOME = homedir();

export const HOST = "127.0.0.1";
export const PORT = Number(process.env.YAREN_PORT || 4096);

export const DATA_DIR = process.env.YAREN_DATA_DIR || join(HOME, ".local/share/yaren-linux-dive");
export const WORKTREE_ROOT = process.env.YAREN_WORKTREE_ROOT || join(HOME, "Yaren-Worktrees");
export const DB_PATH = join(DATA_DIR, "dive.db");
/** Yerel daemon token'ı (32 bayt hex, izin 0600). Log/cevaba asla yazılmaz. */
export const TOKEN_PATH = join(DATA_DIR, "token");
export const AUDIT_PATH = join(DATA_DIR, "audit.log");
export const MCP_CONFIG = join(DATA_DIR, "mcp.json");
export const SKILLS_DIR = join(DATA_DIR, "skills");
/** Özel sağlayıcı API anahtarı burada (izin 600). Repo dışında; log/DB/API'ye asla yazılmaz. */
export const ENV_PATH = join(DATA_DIR, ".env");
export const UI_DIST = process.env.YAREN_UI_DIST || join(import.meta.dir, "../../ui/dist");
export const HELPERS_DIR = process.env.YAREN_HELPERS_DIR || join(import.meta.dir, "../helpers");
export const YDOTOOL_BIN = process.env.YAREN_YDOTOOL_BIN || "ydotool";
export const HOME_DIR = HOME;

/** Veri ve beceri dizinlerini gerektiğinde oluşturur (import anında yan etki yok). */
export function ensureDataDirs() {
  for (const d of [DATA_DIR, SKILLS_DIR]) mkdirSync(d, { recursive: true, mode: 0o700 });
}

/**
 * Yerel model sağlayıcıları (sabit adresler). Fallback YOK: kullanıcı Ayarlar > Model'de
 * hangisini seçerse yalnızca o kullanılır (bkz. providers.ts). Özel OpenAI-uyumlu sağlayıcı
 * kullanıcı tanımlıdır ve sadece seçiliyken, sadece kendi adresine erişilir.
 */
const ports = (process.env.YAREN_PROVIDER_PORTS || "11434,1234,8080").split(",").map(Number);
export const PROVIDERS = [
  { id: "ollama", label: "Ollama", kind: "ollama" as const, base: `http://${HOST}:${ports[0]}` },
  { id: "lmstudio", label: "LM Studio", kind: "openai" as const, base: `http://${HOST}:${ports[1]}` },
  { id: "llama", label: "llama-server", kind: "openai" as const, base: `http://${HOST}:${ports[2]}` },
];
export type Provider = (typeof PROVIDERS)[number];

const ALLOWED_PORTS = new Set(ports);

/**
 * Yerel sağlayıcılar için fetch: 127.0.0.1 ve izinli portlar dışına istek atmaz.
 * Kullanıcının seçtiği Özel sağlayıcı için ayrı, tek-köken kilitli fetch providers.ts'te.
 */
export function localFetch(url: string, init?: RequestInit): Promise<Response> {
  const u = new URL(url);
  if (!(u.hostname === "127.0.0.1" || u.hostname === "localhost") || !ALLOWED_PORTS.has(Number(u.port))) {
    return Promise.reject(new Error(`Engellendi: ${u.host} yerel izin listesinde değil`));
  }
  return fetch(url, init);
}

/** Tarayıcı CSRF / DNS-rebinding koruması: sadece yerel kökenler. */
export const ALLOWED_ORIGINS = new Set([
  `http://${HOST}:${PORT}`,
  `http://localhost:${PORT}`,
  "http://127.0.0.1:5173", // vite dev
  "http://localhost:5173",
]);
export const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);

export const CONTEXT_WARN_TOKENS = 8192;
