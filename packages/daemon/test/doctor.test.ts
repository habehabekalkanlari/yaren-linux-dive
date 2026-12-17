import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { ROOT } from "./helpers";

const DOCTOR = join(ROOT, "packages/daemon/src/doctor.ts");
const HEADER = "Yaren Linux Dive — doctor";

/** Boş bir port bul: aç, portu al, kapat. */
async function freePort(): Promise<number> {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
  const port = s.port;
  s.stop(true);
  return port;
}

/** Sahte daemon: /health ve /tts/status cevap verir. */
function fakeDaemon(port: number, opts: { ttsDelayMs?: number } = {}) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/health") return Response.json({ ok: true, name: "yaren-linux-dive" });
      if (url.pathname === "/tts/status") {
        if (opts.ttsDelayMs) await Bun.sleep(opts.ttsDelayMs);
        return Response.json({ ok: true, engine: "piper-tts", model: "tr_TR-dfki-medium", modelExists: true, speaking: false });
      }
      return new Response("yok", { status: 404 });
    },
  });
}

/** Geçici veri dizini + model_config ayarı. config null ise ayar yazılmaz. */
function makeDataDir(config: unknown | null): string {
  const dir = mkdtempSync(join(tmpdir(), "yaren-doctor-"));
  if (config !== null) {
    const db = new Database(join(dir, "dive.db"), { create: true });
    db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.run("INSERT INTO settings(key, value) VALUES(?, ?)", ["model_config", JSON.stringify(config)]);
    db.close();
  }
  return dir;
}

/** Sahte Seda kurulumu: model dosyaları + python. Geçersiz yol verilirse oluşturulmaz. */
function fakeSeda(dir: string, opts: { model?: string; python?: string } = {}) {
  const model = opts.model ?? join(dir, "seda-model");
  const python = opts.python ?? join(dir, "seda-python");
  if (!opts.model) {
    mkdirSync(join(model, "lm"), { recursive: true });
    mkdirSync(join(model, "vad"), { recursive: true });
    for (const f of [
      "encoder.int8.onnx",
      "decoder.onnx",
      "joiner.int8.onnx",
      "tokens.txt",
      "lm/rnnlm.int8.onnx",
      "lm/2gram.fst",
      "vad/silero_vad.onnx",
    ]) {
      writeFileSync(join(model, f), "x");
    }
  }
  if (!opts.python) writeFileSync(python, "#!/bin/sh\n", { mode: 0o755 });
  return { YAREN_STT_ENGINE: "seda", YAREN_SEDA_MODEL: model, YAREN_SEDA_PYTHON: python };
}

/** doctor CLI'yi ayrı süreçte çalıştır. */
async function runDoctor(env: {
  port: number;
  dataDir: string;
  providerPorts: [number, number, number];
  extraEnv?: Record<string, string>;
}) {
  const proc = Bun.spawn(["bun", DOCTOR], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      YAREN_PORT: String(env.port),
      YAREN_DATA_DIR: env.dataDir,
      YAREN_PROVIDER_PORTS: env.providerPorts.join(","),
      ...env.extraEnv,
    },
  });
  const started = Date.now();
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  return { out, err, code, lines: out.trim().split("\n"), ms: Date.now() - started };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe("Yaren Linux Dive — doctor", () => {
  test("daemon kapalı: başlık, ❌ Daemon, ❌ Sağlayıcı, portlar ℹ️ ve çıkış kodu 1", async () => {
    const port = await freePort();
    const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
    const dataDir = makeDataDir(null);
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));

    const r = await runDoctor({ port, dataDir, providerPorts: [p1, p2, p3], extraEnv: fakeSeda(dataDir) });
    expect(r.code).toBe(1);
    expect(r.lines[0]).toBe(HEADER);
    expect(r.out).toContain(`❌ Daemon: 127.0.0.1:${port} kapalı`);
    expect(r.out).toContain("❌ TTS:");
    expect(r.out).toContain("❌ Sağlayıcı:");
    // Portlar bilgi amaçlı: hepsi ℹ️, hata değil
    expect(r.out).toContain("ℹ️ Ollama (");
    expect(r.out).toContain("ℹ️ LM Studio (");
    expect(r.out).toContain("ℹ️ llama-server (");
    expect(r.out.split("\n").filter((l) => l.includes("Ollama"))[0]).toContain("kapalı");
  }, 15000);

  test("daemon açık, sağlayıcı ayarlı, bir port açık: tüm ✅, portlar ℹ️, çıkış kodu 0", async () => {
    const port = await freePort();
    const daemon = fakeDaemon(port);
    cleanups.push(() => daemon.stop(true));
    const p1 = await freePort();
    const p2 = await freePort();
    const p3 = await freePort();
    // Ollama portunda basit bir TCP sunucusu (açık port bilgisi)
    const open = Bun.serve({ hostname: "127.0.0.1", port: p1, fetch: () => new Response("ok") });
    cleanups.push(() => open.stop(true));

    const dataDir = makeDataDir({ provider: "ollama", model: "sahte:4b" });
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));

    const r = await runDoctor({ port, dataDir, providerPorts: [p1, p2, p3], extraEnv: fakeSeda(dataDir) });
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe(HEADER);
    expect(r.out).toContain(`✅ Daemon: 127.0.0.1:${port} ayakta`);
    expect(r.out).toContain("✅ TTS:");
    expect(r.out).toContain("✅ STT: seda / balanced / model yolu var");
    expect(r.out).toContain("✅ Sağlayıcı: ollama / sahte:4b");
    expect(r.out).toContain(`ℹ️ Ollama (${p1}): açık`);
    expect(r.out).toContain(`ℹ️ LM Studio (${p2}): kapalı`);
    expect(r.out).toContain(`ℹ️ llama-server (${p3}): kapalı`);
    expect(r.out).not.toContain("❌");
  }, 15000);

  test("daemon açık ama sağlayıcı yapılandırması yok: ❌ Sağlayıcı ve çıkış kodu 1", async () => {
    const port = await freePort();
    const daemon = fakeDaemon(port);
    cleanups.push(() => daemon.stop(true));
    const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
    const dataDir = makeDataDir(null);
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));

    const r = await runDoctor({ port, dataDir, providerPorts: [p1, p2, p3], extraEnv: fakeSeda(dataDir) });
    expect(r.code).toBe(1);
    expect(r.lines[0]).toBe(HEADER);
    expect(r.out).toContain(`✅ Daemon: 127.0.0.1:${port} ayakta`);
    expect(r.out).toContain("❌ Sağlayıcı: yapılandırma yok");
  }, 15000);

  test("özel sağlayıcıda adres boşsa yapılandırma yok sayılır", async () => {
    const port = await freePort();
    const daemon = fakeDaemon(port);
    cleanups.push(() => daemon.stop(true));
    const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
    const dataDir = makeDataDir({ provider: "custom", model: "m", custom: { name: "X", baseUrl: "", model: "m", allowImages: false } });
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));

    const r = await runDoctor({ port, dataDir, providerPorts: [p1, p2, p3], extraEnv: fakeSeda(dataDir) });
    expect(r.code).toBe(1);
    expect(r.out).toContain("❌ Sağlayıcı: yapılandırma yok");
  }, 15000);

  test("yavaş /tts/status 1 sn zaman aşımına uğrar ve hızlı biter", async () => {
    const port = await freePort();
    const daemon = fakeDaemon(port, { ttsDelayMs: 4000 });
    cleanups.push(() => daemon.stop(true));
    const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
    const dataDir = makeDataDir({ provider: "ollama", model: "sahte:4b" });
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));

    const r = await runDoctor({ port, dataDir, providerPorts: [p1, p2, p3], extraEnv: fakeSeda(dataDir) });
    expect(r.code).toBe(1);
    expect(r.out).toContain("✅ Daemon:");
    expect(r.out).toContain("❌ TTS:");
    expect(r.ms).toBeLessThan(3000);
  }, 15000);

  test("STT: seda modeli yoksa ❌ STT satırı yolu gösterir ve çıkış kodu 1", async () => {
    const port = await freePort();
    const daemon = fakeDaemon(port);
    cleanups.push(() => daemon.stop(true));
    const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
    const dataDir = makeDataDir({ provider: "ollama", model: "sahte:4b" });
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
    const missing = join(dataDir, "yok-seda-model");

    const r = await runDoctor({
      port,
      dataDir,
      providerPorts: [p1, p2, p3],
      extraEnv: fakeSeda(dataDir, { model: missing }),
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`✅ Daemon: 127.0.0.1:${port} ayakta`);
    expect(r.out).toContain(`❌ STT: seda modeli bulunamadı: ${missing}`);
  }, 15000);

  test("STT: seda python yoksa ❌ STT satırı yolu gösterir", async () => {
    const port = await freePort();
    const daemon = fakeDaemon(port);
    cleanups.push(() => daemon.stop(true));
    const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
    const dataDir = makeDataDir({ provider: "ollama", model: "sahte:4b" });
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
    const missing = join(dataDir, "yok-python");

    const r = await runDoctor({
      port,
      dataDir,
      providerPorts: [p1, p2, p3],
      extraEnv: fakeSeda(dataDir, { python: missing }),
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`❌ STT: seda python bulunamadı: ${missing}`);
  }, 15000);
});
