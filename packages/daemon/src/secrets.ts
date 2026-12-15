import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ENV_PATH } from "./config";
import { registerSecret } from "./redact";

/**
 * API anahtarı deposu: ENV_PATH (~/.local/share/yaren-linux-dive/.env, izin 600).
 * Repo dışında; DB'ye, log'a, audit'e, API yanıtına asla yazılmaz (redact ile birebir maskelenir).
 */
const ENV_KEY = "YAREN_CUSTOM_API_KEY";

function readEnv(): Record<string, string> {
  if (!existsSync(ENV_PATH)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(ENV_PATH, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (v.startsWith('"') && v.endsWith('"')) {
      try {
        v = JSON.parse(v);
      } catch {
        v = v.slice(1, -1);
      }
    } else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

function writeEnv(vars: Record<string, string>) {
  const body =
    "# Yaren Linux Dive — sırlar. Repo dışındadır; paylaşma, commit etme.\n" +
    Object.entries(vars)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join("\n") +
    "\n";
  const tmp = ENV_PATH + ".tmp";
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, ENV_PATH); // atomik
  chmodSync(ENV_PATH, 0o600);
}

export function getApiKey(): string {
  const k = process.env[ENV_KEY] || readEnv()[ENV_KEY] || "";
  registerSecret(k);
  return k;
}

/** undefined/null → dokunma, "" → sil, metin → kaydet */
export function setApiKey(key: string | null | undefined) {
  if (key === null || key === undefined) return;
  const vars = readEnv();
  const k = key.trim();
  if (k) vars[ENV_KEY] = k;
  else delete vars[ENV_KEY];
  writeEnv(vars);
  registerSecret(k);
}

export function maskKey(k: string) {
  if (!k) return null;
  return k.length <= 10 ? "••••" : `${k.slice(0, 3)}••••${k.slice(-4)}`;
}

// Daemon açılışında mevcut anahtarı maskeleme listesine al
getApiKey();
