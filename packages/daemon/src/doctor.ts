#!/usr/bin/env bun
/**
 * Yaren Linux Dive — doctor
 * Kurulumu kontrol eder. Yalnızca okuma yapar; hiçbir dosya/ayar değiştirmez.
 * Ağ istekleri sadece 127.0.0.1 adresine gider, zaman aşımı 1 saniyedir.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { Database } from "bun:sqlite";

const HOST = "127.0.0.1";
const PORT = Number(process.env.YAREN_PORT || 4096);
const DATA_DIR = process.env.YAREN_DATA_DIR || join(homedir(), ".local/share/yaren-linux-dive");
const TIMEOUT_MS = 1000;

const providerPorts = (process.env.YAREN_PROVIDER_PORTS || "11434,1234,8080").split(",").map(Number);
const PROVIDER_PORTS = [
  { label: "Ollama", port: providerPorts[0] },
  { label: "LM Studio", port: providerPorts[1] },
  { label: "llama-server", port: providerPorts[2] },
];

/** 127.0.0.1'e GET; 1 sn zaman aşımı. Sadece 127.0.0.1 kabul edilir. */
async function getJson(url: string): Promise<{ ok: true; data: any } | { ok: false }> {
  const u = new URL(url);
  if (u.hostname !== HOST) return { ok: false };
  try {
    const res = await fetch(u, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { ok: false };
    return { ok: true, data: await res.json() };
  } catch {
    return { ok: false };
  }
}

/** 127.0.0.1:port TCP bağlantı denemesi; 1 sn zaman aşımı. */
function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect({ host: HOST, port });
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(v);
    };
    const timer = setTimeout(() => finish(false), TIMEOUT_MS);
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false));
  });
}

/** Sağlayıcı yapılandırmasını dive.db'den salt-okunur oku. */
function readProviderConfig(): { ok: true; text: string } | { ok: false } {
  const dbPath = join(DATA_DIR, "dive.db");
  if (!existsSync(dbPath)) return { ok: false };
  try {
    const db = new Database(dbPath, { readonly: true });
    const row = db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'model_config'").get();
    db.close();
    if (!row) return { ok: false };
    const c = JSON.parse(row.value);
    if (!c || typeof c !== "object") return { ok: false };
    if (!["ollama", "lmstudio", "llama", "custom"].includes(c.provider)) return { ok: false };
    if (c.provider === "custom") {
      const base = String(c.custom?.baseUrl ?? "").trim();
      const model = String(c.model ?? c.custom?.model ?? "").trim();
      if (!base) return { ok: false };
      return { ok: true, text: `custom (${base}) / ${model || "model seçilmemiş"}` };
    }
    const model = typeof c.model === "string" && c.model ? c.model : "otomatik";
    return { ok: true, text: `${c.provider} / ${model}` };
  } catch {
    return { ok: false };
  }
}

async function main() {
  const lines: string[] = ["Yaren Linux Dive — doctor"];
  let failed = false;

  // 1) Daemon
  const health = await getJson(`http://${HOST}:${PORT}/health`);
  if (health.ok) lines.push(`✅ Daemon: ${HOST}:${PORT} ayakta`);
  else {
    lines.push(`❌ Daemon: ${HOST}:${PORT} kapalı`);
    failed = true;
  }

  // 2) /tts/status
  const tts = await getJson(`http://${HOST}:${PORT}/tts/status`);
  if (tts.ok && tts.data && typeof tts.data === "object") {
    const engine = tts.data.engine ?? "bilinmiyor";
    const model = tts.data.model ? String(tts.data.model).split("/").pop() : "model yok";
    const warn = tts.data.ok === false && tts.data.error ? ` (hazır değil: ${String(tts.data.error).slice(0, 80)})` : "";
    lines.push(`✅ TTS: ${engine} / ${model}${warn}`);
  } else {
    lines.push("❌ TTS: /tts/status cevap vermiyor");
    failed = true;
  }

  // 3) Sağlayıcı yapılandırması
  const cfg = readProviderConfig();
  if (cfg.ok) lines.push(`✅ Sağlayıcı: ${cfg.text}`);
  else {
    lines.push("❌ Sağlayıcı: yapılandırma yok");
    failed = true;
  }

  // 4) Yerel model portları — bilgi amaçlı, hata sayılmaz
  for (const p of PROVIDER_PORTS) {
    const open = await portOpen(p.port);
    lines.push(`ℹ️ ${p.label} (${p.port}): ${open ? "açık" : "kapalı"}`);
  }

  console.log(lines.join("\n"));
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.log("Yaren Linux Dive — doctor");
  console.log(`❌ Doctor: beklenmeyen hata: ${String((e as Error)?.message ?? e)}`);
  process.exit(1);
});
