#!/usr/bin/env bun
/**
 * Yaren Linux Dive — doctor
 * Kurulumu kontrol eder. Yalnızca okuma yapar; hiçbir dosya/ayar değiştirmez.
 * Ağ istekleri sadece 127.0.0.1 adresine gider, zaman aşımı 1 saniyedir.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { execFileSync } from "node:child_process";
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

/** Yerel token dosyasından okur (CLI istemcisi); yoksa boş. Loga yazılmaz. */
function readDaemonToken(): string {
  try {
    return readFileSync(join(DATA_DIR, "token"), "utf8").trim();
  } catch {
    return "";
  }
}

/** 127.0.0.1'e GET; 1 sn zaman aşımı. Sadece 127.0.0.1 kabul edilir. */
async function getJson(url: string): Promise<{ ok: true; data: any } | { ok: false }> {
  const u = new URL(url);
  if (u.hostname !== HOST) return { ok: false };
  try {
    const token = readDaemonToken();
    const res = await fetch(u, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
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

const SEDA_MODEL_FILES = [
  "encoder.int8.onnx",
  "decoder.onnx",
  "joiner.int8.onnx",
  "tokens.txt",
  "lm/rnnlm.int8.onnx",
  "lm/2gram.fst",
  "vad/silero_vad.onnx",
];

/** STT motoru satırı: yerel model/python varlığını denetler (motor env ile seçilir). */
function sttDoctor(): { ok: boolean; line: string } {
  const rawEngine = (process.env.YAREN_STT_ENGINE || "seda").trim().toLowerCase();
  const engine = rawEngine === "earlybird" ? "earlybird" : "seda";
  if (engine === "seda") {
    const rawMode = (process.env.YAREN_SEDA_MODE || "balanced").trim().toLowerCase();
    const mode = rawMode === "fast" || rawMode === "accurate" ? rawMode : "balanced";
    const model = process.env.YAREN_SEDA_MODEL || join(DATA_DIR, "voice-seda", "model");
    const python = process.env.YAREN_SEDA_PYTHON || join(DATA_DIR, "voice-seda", "venv", "bin", "python");
    if (!SEDA_MODEL_FILES.every((f) => existsSync(join(model, f)))) {
      return { ok: false, line: `❌ STT: seda modeli bulunamadı: ${model}` };
    }
    if (!existsSync(python)) {
      return { ok: false, line: `❌ STT: seda python bulunamadı: ${python}` };
    }
    return { ok: true, line: `✅ STT: seda / ${mode} / model yolu var` };
  }
  const modelDir = process.env.YAREN_VOICE_MODEL_DIR || join(import.meta.dir, "voice", "model");
  const python = process.env.YAREN_VOICE_PYTHON || join(DATA_DIR, "voice", "venv", "bin", "python3");
  const files = ["config.json", "tokenizer.json", "earlybird.safetensors"];
  if (!files.every((f) => existsSync(join(modelDir, f)))) {
    return { ok: false, line: `❌ STT: earlybird modeli bulunamadı: ${modelDir}` };
  }
  if (!existsSync(python)) {
    return { ok: false, line: `❌ STT: earlybird python bulunamadı: ${python}` };
  }
  return { ok: true, line: "✅ STT: earlybird / model yolu var" };
}

/** AT-SPI erişilebilirlik servisi: org.a11y.Bus + kayıt defteri yanıt veriyor mu? */
function atspiDoctor(): { ok: boolean; line: string } {
  let address = "";
  try {
    const out = execFileSync(
      "gdbus",
      ["call", "--session", "--dest", "org.a11y.Bus", "--object-path", "/org/a11y/bus", "--method", "org.a11y.Bus.GetAddress"],
      { encoding: "utf8", timeout: 1200, stdio: ["ignore", "pipe", "ignore"] },
    );
    const m = /'([^']+)'/.exec(out);
    address = m?.[1] ?? "";
  } catch {
    address = "";
  }
  if (!address) {
    return {
      ok: false,
      line: "⚠️ AT-SPI: erişilebilirlik servisi çalışmıyor (org.a11y.Bus yok — at-spi2-core paketini kurun ve oturumu yeniden açın)",
    };
  }
  try {
    execFileSync(
      "gdbus",
      [
        "call",
        "--address",
        address,
        "--dest",
        "org.a11y.atspi.Registry",
        "--object-path",
        "/org/a11y/atspi/accessible/root",
        "--method",
        "org.a11y.atspi.Accessible.GetRoleName",
      ],
      { encoding: "utf8", timeout: 1200, stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    return {
      ok: false,
      line: "⚠️ AT-SPI: erişilebilirlik servisi çalışmıyor (org.a11y.atspi kayıt defteri cevap vermiyor — at-spi2-core servisini kontrol edin)",
    };
  }
  let toolkit: boolean | null = null;
  try {
    const gs = execFileSync("gsettings", ["get", "org.gnome.desktop.interface", "toolkit-accessibility"], {
      encoding: "utf8",
      timeout: 800,
      stdio: ["ignore", "pipe", "ignore"],
    });
    toolkit = /true/i.test(gs);
  } catch { /* gsettings yoksa/okunamazsa erişilebilirlik kapalı varsayılır */ }
  try {
    execFileSync("python3", ["-c", "import gi"], { timeout: 1000, stdio: "ignore" });
  } catch {
    return {
      ok: false,
      line: "⚠️ AT-SPI: servis çalışıyor ama python3-gi eksik — guide yardımcısı çalışamaz",
    };
  }
  if (toolkit === false) {
    return {
      ok: true,
      line: "⚠️ AT-SPI: servis çalışıyor; toolkit-accessibility=false (Electron/GTK ağacı eksik olabilir). Açmak için: gsettings set org.gnome.desktop.interface toolkit-accessibility true — Electron/Chromium uygulamaları ayrıca --force-renderer-accessibility ile açılmalı (Yaren kendi pencerelerine bu bayrağı ekler)",
    };
  }
  return {
    ok: true,
    line:
      toolkit === true
        ? "✅ AT-SPI: erişilebilirlik servisi çalışıyor (toolkit-accessibility=true; Electron/Chromium için --force-renderer-accessibility gerekir — Yaren pencerelerinde açık)"
        : "✅ AT-SPI: erişilebilirlik servisi çalışıyor (toolkit-accessibility okunamadı; Electron/Chromium için --force-renderer-accessibility gerekir — Yaren pencerelerinde açık)",
  };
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

  // 2b) STT motoru (Seda varsayılan / Earlybird)
  const stt = sttDoctor();
  lines.push(stt.line);
  if (!stt.ok) failed = true;

  // 2c) AT-SPI erişilebilirlik servisi (guide öğe bulma için)
  const atspi = atspiDoctor();
  lines.push(atspi.line);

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
