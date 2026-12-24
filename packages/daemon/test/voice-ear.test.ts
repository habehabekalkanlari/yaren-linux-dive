import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sedaMode, sedaModelDir, sedaThreads, sttEngine, voiceMicCommand } from "../src/voice-ear";
import { post, readSse, startDaemon, type Daemon } from "./helpers";

const PORTS: [number, number, number] = [14451, 14452, 14453];
const NEW_PORTS: [number, number, number] = [14461, 14462, 14463];
const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_VOICE_PREWARM: "0", YAREN_STT_ENGINE: "earlybird" };

/** Sahte worker: earlybird_worker.py protokolünü taklit eder (torch/model gerekmez). */
function fakeWorker(
  dir: string,
  finalText = "Yaren, terminali aç",
  words: [string, number][] = [["Yaren,", 0.9], ["terminali", 0.95], ["aç", 0.99]],
) {
  const p = join(dir, "fake-worker.py");
  const argsFile = join(dir, "worker-args.txt");
  const wordsJson = JSON.stringify(words);
  writeFileSync(
    p,
    `#!/bin/sh
printf '%s\\n' "$@" > ${JSON.stringify(argsFile)}
echo '{"ev":"ready","loadMs":1,"threads":1,"sr":16000,"step":1280}'
head -c 2560 >/dev/null
echo '{"ev":"update","t":0.08,"text":"Yaren, ter","words":[["Yaren,",0.9],["ter",0.8]],"guess":[["minali",0.4]]}'
cat >/dev/null
echo '{"ev":"final","t":0.4,"text":${JSON.stringify(finalText)},"words":${wordsJson},"guess":[]}'
`,
    { mode: 0o755 },
  );
  return p;
}

/** Sahte mikrofon: 16 kHz mono s16le PCM akıtır (80 ms'lik dilimler). */
function fakeMic(dir: string, chunks = 4, delayMs = 30, amplitude = 2000, freq = 440) {
  const p = join(dir, "fake-mic.py");
  writeFileSync(
    p,
    `#!/usr/bin/python3
import math, struct, sys, time
sr = 16000
amp = ${amplitude}
freq = ${freq}
n = 1280
samples = 0
for _ in range(${chunks}):
    vals = [int(amp * math.sin(2 * math.pi * freq * (samples + i) / sr)) for i in range(n)]
    sys.stdout.buffer.write(struct.pack("<" + "h" * n, *vals))
    sys.stdout.buffer.flush()
    samples += n
    time.sleep(${delayMs} / 1000)
`,
    { mode: 0o755 },
  );
  return p;
}

function workerArgs(dir: string): string[] {
  return readFileSync(join(dir, "worker-args.txt"), "utf8").split("\n").filter(Boolean);
}

function collectLogs(d: Daemon) {
  let text = "";
  const dec = new TextDecoder();
  void (async () => {
    try {
      for await (const chunk of d.proc.stdout as ReadableStream<Uint8Array>) text += dec.decode(chunk, { stream: true });
    } catch { /* akış kapanınca okuma biter */ }
  })();
  return { text: () => text };
}

async function waitForLog(logs: { text: () => string }, needle: string, ms = 3000) {
  const t0 = Date.now();
  while (!logs.text().includes(needle)) {
    if (Date.now() - t0 > ms) throw new Error(`log bulunamadı: ${needle}\n--- log ---\n${logs.text()}`);
    await Bun.sleep(20);
  }
}

/** Sahte model dizini: yalnızca varlık denetimi için dosyalar. */
function dummyModel(dir: string) {
  const m = join(dir, "model");
  mkdirSync(m, { recursive: true });
  for (const f of ["config.json", "tokenizer.json", "earlybird.safetensors"]) writeFileSync(join(m, f), "x");
  return m;
}

/** Sahte Seda model dizini: varlık denetimi için gerekli dosyalar. */
function dummySedaModel(dir: string) {
  const m = join(dir, "seda-model");
  mkdirSync(join(m, "lm"), { recursive: true });
  mkdirSync(join(m, "vad"), { recursive: true });
  for (const f of [
    "encoder.int8.onnx",
    "decoder.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
    "lm/rnnlm.int8.onnx",
    "lm/2gram.fst",
    "vad/silero_vad.onnx",
  ]) {
    writeFileSync(join(m, f), "x");
  }
  return m;
}

/** Sahte Seda worker: seda_worker.py protokolünü taklit eder; spawn sayısı ve argümanları kaydeder. */
function fakeSedaWorker(
  dir: string,
  opts: { finalText?: string; words?: [string, number][]; readyDelayMs?: number } = {},
) {
  const p = join(dir, "fake-seda-worker.py");
  const argsFile = join(dir, "worker-args.txt");
  const spawnFile = join(dir, "seda-spawns.txt");
  const finalText = opts.finalText ?? "yaran terminali aç";
  const words = opts.words ?? [["yaran", 0.96], ["terminali", 0.95], ["aç", 0.99]];
  const delay = opts.readyDelayMs ?? 0;
  writeFileSync(
    p,
    `#!/bin/sh
printf '%s\\n' "$@" > ${JSON.stringify(argsFile)}
echo spawn >> ${JSON.stringify(spawnFile)}
${delay ? `sleep ${(delay / 1000).toFixed(3)}\n` : ""}echo '{"ev":"ready","loadMs":${delay},"threads":2,"sr":16000,"step":1280,"lang":"tr"}'
head -c 2560 >/dev/null
echo '{"ev":"update","t":0.08,"text":"yaran ter","words":[],"guess":[]}'
cat >/dev/null
echo '{"ev":"final","t":0.4,"text":${JSON.stringify(finalText)},"words":${JSON.stringify(words)},"guess":[]}'
`,
    { mode: 0o755 },
  );
  return p;
}

function sedaEnv(dir: string, extra: Record<string, string> = {}) {
  return {
    ...OFF,
    YAREN_STT_ENGINE: "seda",
    YAREN_SEDA_PYTHON: extra.YAREN_SEDA_PYTHON ?? fakeSedaWorker(dir),
    YAREN_SEDA_MODEL: extra.YAREN_SEDA_MODEL ?? dummySedaModel(dir),
    YAREN_VOICE_MIC_CMD: extra.YAREN_VOICE_MIC_CMD ?? fakeMic(dir),
    ...extra,
  };
}

function earEnv(dir: string, extra: Record<string, string> = {}) {
  return {
    ...OFF,
    YAREN_VOICE_PYTHON: extra.YAREN_VOICE_PYTHON ?? fakeWorker(dir),
    YAREN_VOICE_MIC_CMD: extra.YAREN_VOICE_MIC_CMD ?? fakeMic(dir),
    YAREN_VOICE_MODEL_DIR: dummyModel(dir),
    ...extra,
  };
}

describe("Yerel kulak — canlı konuşma → metin (Earlybird protokolü)", () => {
  let d: Daemon;

  test("voiceMicCommand: YAREN_VOICE_MIC_CMD JSON ve boşluklu biçimi ayrıştırır", () => {
    const prev = process.env.YAREN_VOICE_MIC_CMD;
    const prevMic = process.env.YAREN_MIC_CMD;
    try {
      process.env.YAREN_VOICE_MIC_CMD = '["parec","--raw"]';
      expect(voiceMicCommand()).toEqual(["parec", "--raw"]);
      process.env.YAREN_VOICE_MIC_CMD = "arecord -q";
      expect(voiceMicCommand()).toEqual(["arecord", "-q"]);
    } finally {
      if (prev === undefined) delete process.env.YAREN_VOICE_MIC_CMD;
      else process.env.YAREN_VOICE_MIC_CMD = prev;
      if (prevMic === undefined) delete process.env.YAREN_MIC_CMD;
      else process.env.YAREN_MIC_CMD = prevMic;
    }
  });

  test("akış: ready → update → final; uyandırma kelimesi atılır, metin uydurulmaz", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-ear-"));
    d = await startDaemon({ port: PORTS[0], providerPorts: PORTS, env: earEnv(dir) });
    try {
      const st = await (await fetch(`${d.base}/voice/ear/status`)).json();
      expect(st.ok).toBe(true);
      expect(st.engine).toBe("earlybird");

      const r = await post(d.base, "/voice/ear/stream", {});
      expect(r.status).toBe(200);
      const events = await readSse(r, undefined, (ev) => ev === "final");
      expect(events.some((e) => e.ev === "ready")).toBe(true);
      const upd = events.find((e) => e.ev === "update");
      expect(upd?.data.raw).toBe("Yaren, ter");
      expect(upd?.data.text).toBe("ter"); // "Yaren," atıldı
      const fin = events.find((e) => e.ev === "final");
      expect(fin?.data.raw).toBe("Yaren, terminali aç");
      expect(fin?.data.text).toBe("terminali aç");

      // STT dili worker'a açıkça geçer (varsayılan tr)
      const args = workerArgs(dir);
      expect(args).toContain("--language");
      expect(args[args.indexOf("--language") + 1]).toBe("tr");

      // dinleme bitince oturum temizlendi: durdur "zaten dinliyorum" demez
      const again = await post(d.base, "/voice/ear/stop", {});
      expect((await again.json()).stopping).toBe(false);
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("durdur: /voice/ear/stop mikrofonu kapatır, kalan ses final olur, akış kapanır", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-ear-"));
    const env = { ...OFF, YAREN_VOICE_PYTHON: fakeWorker(dir), YAREN_VOICE_MIC_CMD: fakeMic(dir, 300, 50), YAREN_VOICE_MODEL_DIR: dummyModel(dir) };
    d = await startDaemon({ port: PORTS[1], providerPorts: PORTS, env });
    try {
      const t0 = Date.now();
      const r = await post(d.base, "/voice/ear/stream", {});
      let asked = false;
      const events = await readSse(
        r,
        (ev) => {
          if (ev === "update" && !asked) {
            asked = true;
            void post(d.base, "/voice/ear/stop", {});
          }
        },
        (ev) => ev === "final",
      );
      expect(asked).toBe(true);
      expect(events.some((e) => e.ev === "final")).toBe(true);
      expect(Date.now() - t0).toBeLessThan(5000); // 15 sn'lik mikrofon kesildi
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("ön ısıtma: sıcak worker hazırlanır (warm=true), akış onu kullanır", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-ear-"));
    const env = {
      ...OFF,
      YAREN_VOICE_PREWARM: "1",
      YAREN_VOICE_PYTHON: fakeWorker(dir),
      YAREN_VOICE_MIC_CMD: fakeMic(dir),
      YAREN_VOICE_MODEL_DIR: dummyModel(dir),
    };
    const P: [number, number, number] = [14455, 14456, 14457];
    d = await startDaemon({ port: P[0], providerPorts: P, env });
    try {
      const r1 = await post(d.base, "/voice/ear/prewarm", {});
      expect((await r1.json()).ok).toBe(true);
      let warm = false;
      for (let i = 0; i < 60 && !warm; i++) {
        warm = (await (await fetch(`${d.base}/voice/ear/status`)).json()).warm === true;
        if (!warm) await Bun.sleep(50);
      }
      expect(warm).toBe(true);

      const r = await post(d.base, "/voice/ear/stream", {});
      const events = await readSse(r, undefined, (ev) => ev === "final");
      expect(events.some((e) => e.ev === "ready")).toBe(true);
      expect(events.find((e) => e.ev === "final")?.data.text).toBe("terminali aç");
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("kulak kurulu değilse açıkça söyler; akış metin üretmez (503)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-ear-"));
    const data = mkdtempSync(join(tmpdir(), "yaren-ear-data-"));
    d = await startDaemon({
      port: PORTS[2],
      providerPorts: PORTS,
      env: { ...OFF, YAREN_DATA_DIR: data, YAREN_VOICE_MODEL_DIR: dummyModel(dir) },
    });
    try {
      const st = await (await fetch(`${d.base}/voice/status`)).json();
      expect(st.ear.ok).toBe(false);
      expect(String(st.ear.reason)).toContain("Python ortamı yok");
      expect(String(st.ear.hint)).toContain("setup-venv.sh");

      const r = await post(d.base, "/voice/ear/stream", {});
      expect(r.status).toBe(503);
      const j = await r.json();
      expect(String(j.error)).toContain("Python ortamı yok");
      expect(j.text).toBeUndefined();
      expect(j.ok).toBeUndefined();
    } finally {
      await d.stop();
    }
  }, 30_000);
});

describe("Yerel kulak — STT dil kilidi, VAD ve güven kapısı", () => {
  let d: Daemon;

  test("sessiz mikrofon: VAD altında final boş, update yok, log düşer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-ear-"));
    const env = earEnv(dir, { YAREN_VOICE_MIC_CMD: fakeMic(dir, 4, 30, 50) });
    d = await startDaemon({ port: NEW_PORTS[0], providerPorts: NEW_PORTS, env });
    const logs = collectLogs(d);
    try {
      const r = await post(d.base, "/voice/ear/stream", {});
      const events = await readSse(r, undefined, (ev) => ev === "final");
      const fin = events.find((e) => e.ev === "final");
      expect(fin?.data.text).toBe("");
      expect(fin?.data.raw).toBe("");
      expect(events.some((e) => e.ev === "update")).toBe(false);
      await waitForLog(logs, "[ear] final suppressed reason=vad");
      expect(logs.text()).toContain("rms=");
      expect(logs.text()).toContain("threshold=400");
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("düşük güvenli final boş döner ve loglanır", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-ear-"));
    const env = earEnv(dir, {
      YAREN_VOICE_PYTHON: fakeWorker(dir, "Yaren, terminali aç", [
        ["Yaren,", 0.1],
        ["terminali", 0.1],
        ["aç", 0.1],
      ]),
    });
    d = await startDaemon({ port: NEW_PORTS[1], providerPorts: NEW_PORTS, env });
    const logs = collectLogs(d);
    try {
      const r = await post(d.base, "/voice/ear/stream", {});
      const events = await readSse(r, undefined, (ev) => ev === "final");
      const fin = events.find((e) => e.ev === "final");
      expect(fin?.data.text).toBe("");
      await waitForLog(logs, "[ear] final suppressed reason=confidence");
      expect(logs.text()).toContain("conf=0.100");
      expect(logs.text()).toContain("threshold=0.3");
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("Türkçe kilidi: yabancı halüsinasyon finali boş döner ve loglanır", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-ear-"));
    const env = earEnv(dir, {
      YAREN_VOICE_PYTHON: fakeWorker(dir, "Not a way out of", [
        ["Not", 0.99],
        ["a", 0.99],
        ["way", 0.99],
        ["out", 0.99],
        ["of", 0.99],
      ]),
    });
    d = await startDaemon({ port: NEW_PORTS[2], providerPorts: NEW_PORTS, env });
    const logs = collectLogs(d);
    try {
      const r = await post(d.base, "/voice/ear/stream", {});
      const events = await readSse(r, undefined, (ev) => ev === "final");
      const fin = events.find((e) => e.ev === "final");
      expect(fin?.data.text).toBe("");
      await waitForLog(logs, "[ear] final suppressed reason=language");
      expect(logs.text()).toContain("lang=tr");
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("YAREN_STT_LANG=en: worker'a en gider, İngilizce final dil kapısına takılmaz", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-ear-"));
    const env = earEnv(dir, {
      YAREN_STT_LANG: "en",
      YAREN_VOICE_PYTHON: fakeWorker(dir, "Minimal", [["Minimal", 0.99]]),
    });
    d = await startDaemon({ port: 14464, providerPorts: NEW_PORTS, env });
    try {
      const r = await post(d.base, "/voice/ear/stream", {});
      const events = await readSse(r, undefined, (ev) => ev === "final");
      const fin = events.find((e) => e.ev === "final");
      expect(fin?.data.text).toBe("Minimal");
      const args = workerArgs(dir);
      expect(args[args.indexOf("--language") + 1]).toBe("en");
    } finally {
      await d.stop();
    }
  }, 30_000);
});

describe("Seda motoru — seçici, parametreler, ısınma ve sessiz düşüş yasağı", () => {
  let d: Daemon;

  test("motor seçici: varsayılan seda, earlybird açıkça seçilir; Seda varsayılanları env ile ezilir", () => {
    const keys = ["YAREN_STT_ENGINE", "YAREN_SEDA_MODE", "YAREN_SEDA_THREADS", "YAREN_SEDA_MODEL"];
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of keys) delete process.env[k];
      expect(sttEngine()).toBe("seda");
      expect(sedaMode()).toBe("balanced");
      expect(sedaThreads()).toBe(2);
      expect(sedaModelDir()).toContain(join("voice-seda", "model"));

      process.env.YAREN_STT_ENGINE = "earlybird";
      expect(sttEngine()).toBe("earlybird");
      process.env.YAREN_STT_ENGINE = "seda";
      expect(sttEngine()).toBe("seda");
      process.env.YAREN_STT_ENGINE = "bilinmeyen";
      expect(sttEngine()).toBe("seda");

      process.env.YAREN_SEDA_MODE = "fast";
      expect(sedaMode()).toBe("fast");
      process.env.YAREN_SEDA_MODE = "gecersiz";
      expect(sedaMode()).toBe("balanced");
      process.env.YAREN_SEDA_THREADS = "4";
      expect(sedaThreads()).toBe(4);
      process.env.YAREN_SEDA_THREADS = "0";
      expect(sedaThreads()).toBe(2);
      process.env.YAREN_SEDA_MODEL = "/tmp/ozel-seda-model";
      expect(sedaModelDir()).toBe("/tmp/ozel-seda-model");
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    }
  });

  test("Seda: varsayılan parametrelerle çalışır, 'yaran' uyandırma kelimesi atılır", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-seda-"));
    const env = sedaEnv(dir);
    d = await startDaemon({ port: 14480, providerPorts: NEW_PORTS, env });
    try {
      const st = await (await fetch(`${d.base}/voice/ear/status`)).json();
      expect(st.ok).toBe(true);
      expect(st.engine).toBe("seda");
      expect(st.mode).toBe("balanced");

      const r = await post(d.base, "/voice/ear/stream", {});
      expect(r.status).toBe(200);
      const events = await readSse(r, undefined, (ev) => ev === "final");
      expect(events.some((e) => e.ev === "ready")).toBe(true);
      expect(events.find((e) => e.ev === "update")?.data.text).toBe("ter");
      const fin = events.find((e) => e.ev === "final");
      expect(fin?.data.raw).toBe("yaran terminali aç");
      expect(fin?.data.text).toBe("terminali aç");

      const args = workerArgs(dir);
      expect(args).toContain("--model");
      expect(args[args.indexOf("--model") + 1]).toBe(env.YAREN_SEDA_MODEL);
      expect(args[args.indexOf("--threads") + 1]).toBe("2");
      expect(args[args.indexOf("--mode") + 1]).toBe("balanced");
      expect(args[args.indexOf("--language") + 1]).toBe("tr");
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("Seda: YAREN_SEDA_MODE ve YAREN_SEDA_THREADS worker'a geçer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-seda-"));
    const env = sedaEnv(dir, { YAREN_SEDA_MODE: "fast", YAREN_SEDA_THREADS: "3" });
    d = await startDaemon({ port: 14481, providerPorts: NEW_PORTS, env });
    try {
      const st = await (await fetch(`${d.base}/voice/ear/status`)).json();
      expect(st.ok).toBe(true);
      expect(st.mode).toBe("fast");

      const r = await post(d.base, "/voice/ear/stream", {});
      const events = await readSse(r, undefined, (ev) => ev === "final");
      expect(events.some((e) => e.ev === "final")).toBe(true);
      const args = workerArgs(dir);
      expect(args[args.indexOf("--mode") + 1]).toBe("fast");
      expect(args[args.indexOf("--threads") + 1]).toBe("3");
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("Seda modeli yoksa: sessizce Earlybird'e düşmez, [ear] logunda açık hata, akış 503", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-seda-"));
    const missing = join(dir, "yok-seda-model");
    const env = {
      ...sedaEnv(dir, { YAREN_SEDA_MODEL: missing }),
      YAREN_VOICE_PYTHON: fakeWorker(dir),
      YAREN_VOICE_MODEL_DIR: dummyModel(dir),
    };
    d = await startDaemon({ port: 14482, providerPorts: NEW_PORTS, env });
    const logs = collectLogs(d);
    try {
      const st = await (await fetch(`${d.base}/voice/ear/status`)).json();
      expect(st.ok).toBe(false);
      expect(st.engine).toBe("seda");
      expect(String(st.reason)).toContain(`Seda modeli bulunamadı: ${missing}`);

      const r = await post(d.base, "/voice/ear/stream", {});
      expect(r.status).toBe(503);
      const j = await r.json();
      expect(String(j.error)).toContain("Seda modeli bulunamadı");
      await waitForLog(logs, "[ear] error");
      expect(logs.text()).toContain("Seda modeli bulunamadı");
      // Earlybird worker'ı hiç başlatılmadı (sessiz fallback yok)
      expect(existsSync(join(dir, "worker-args.txt"))).toBe(false);
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("Seda Python yoksa: [ear] logunda açık hata, akış 503", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-seda-"));
    const missingPy = join(dir, "yok-python");
    const env = sedaEnv(dir, { YAREN_SEDA_PYTHON: missingPy });
    d = await startDaemon({ port: 14483, providerPorts: NEW_PORTS, env });
    const logs = collectLogs(d);
    try {
      const st = await (await fetch(`${d.base}/voice/ear/status`)).json();
      expect(st.ok).toBe(false);
      expect(st.engine).toBe("seda");
      expect(String(st.reason)).toContain("Seda Python ortamı yok");

      const r = await post(d.base, "/voice/ear/stream", {});
      expect(r.status).toBe(503);
      await waitForLog(logs, "[ear] error");
      expect(logs.text()).toContain("Seda Python ortamı yok");
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("ısınma: daemon açılışında Seda worker hazırlanır, ilk oturum onu kullanır, bitince yenisini ısıtır", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-seda-"));
    const env = { ...sedaEnv(dir), YAREN_VOICE_PREWARM: "1" };
    const spawnFile = join(dir, "seda-spawns.txt");
    const spawnCount = () => (existsSync(spawnFile) ? readFileSync(spawnFile, "utf8").trim().split("\n").filter(Boolean).length : 0);
    d = await startDaemon({ port: 14484, providerPorts: NEW_PORTS, env });
    try {
      // Daemon açılışındaki arka plan ısınması ready olana kadar bekle
      let warm = false;
      for (let i = 0; i < 100 && !warm; i++) {
        warm = (await (await fetch(`${d.base}/voice/ear/status`)).json()).warm === true;
        if (!warm) await Bun.sleep(30);
      }
      expect(warm).toBe(true);
      expect(spawnCount()).toBe(1);

      const r = await post(d.base, "/voice/ear/stream", {});
      const events = await readSse(r, undefined, (ev) => ev === "final");
      expect(events.some((e) => e.ev === "ready")).toBe(true);
      expect(events.find((e) => e.ev === "final")?.data.text).toBe("terminali aç");
      // Isınmış worker kullanıldı: yeni süreç başlamadı
      expect(spawnCount()).toBe(1);

      // Oturum bitince bir sonraki worker arka planda ısıtılır
      let warm2 = false;
      for (let i = 0; i < 100 && !warm2; i++) {
        await Bun.sleep(50);
        warm2 = (await (await fetch(`${d.base}/voice/ear/status`)).json()).warm === true;
      }
      expect(warm2).toBe(true);
      expect(spawnCount()).toBe(2);
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("ısınma sürerken kulak açılırsa bekler, hata vermez", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-seda-"));
    const env = {
      ...sedaEnv(dir, { YAREN_SEDA_PYTHON: fakeSedaWorker(dir, { readyDelayMs: 500 }) }),
      YAREN_VOICE_PREWARM: "1",
    };
    const spawnFile = join(dir, "seda-spawns.txt");
    d = await startDaemon({ port: 14485, providerPorts: NEW_PORTS, env });
    try {
      // Ön ısıtma süreci başlamış ama henüz ready değil
      for (let i = 0; i < 100 && !existsSync(spawnFile); i++) await Bun.sleep(10);
      expect(existsSync(spawnFile)).toBe(true);
      const st = await (await fetch(`${d.base}/voice/ear/status`)).json();
      expect(st.warm).toBe(false);

      const r = await post(d.base, "/voice/ear/stream", {});
      expect(r.status).toBe(200);
      const events = await readSse(r, undefined, (ev) => ev === "final");
      expect(events.some((e) => e.ev === "error")).toBe(false);
      expect(events.some((e) => e.ev === "ready")).toBe(true);
      expect(events.find((e) => e.ev === "final")?.data.text).toBe("terminali aç");
    } finally {
      await d.stop();
    }
  }, 30_000);
});
