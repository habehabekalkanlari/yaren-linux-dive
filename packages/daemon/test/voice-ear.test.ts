import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { voiceMicCommand } from "../src/voice-ear";
import { post, readSse, startDaemon, type Daemon } from "./helpers";

const PORTS: [number, number, number] = [14451, 14452, 14453];
const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_VOICE_PREWARM: "0" };

/** Sahte worker: earlybird_worker.py protokolünü taklit eder (torch/model gerekmez). */
function fakeWorker(dir: string, finalText = "Yaren, terminali aç") {
  const p = join(dir, "fake-worker.py");
  writeFileSync(
    p,
    `#!/bin/sh
echo '{"ev":"ready","loadMs":1,"threads":1,"sr":16000,"step":1280}'
head -c 2560 >/dev/null
echo '{"ev":"update","t":0.08,"text":"Yaren, ter","words":[["Yaren,",0.9],["ter",0.8]],"guess":[["minali",0.4]]}'
cat >/dev/null
echo '{"ev":"final","t":0.4,"text":"${finalText}","words":[["Yaren,",0.9],["terminali",0.95],["aç",0.99]],"guess":[]}'
`,
    { mode: 0o755 },
  );
  return p;
}

/** Sahte mikrofon: 16 kHz mono s16le PCM akıtır (80 ms'lik dilimler). */
function fakeMic(dir: string, chunks = 4, delayMs = 30) {
  const p = join(dir, "fake-mic.py");
  writeFileSync(
    p,
    `#!/usr/bin/python3
import sys, time
chunk = b"\\x00\\x01" * 1280
for _ in range(${chunks}):
    sys.stdout.buffer.write(chunk)
    sys.stdout.buffer.flush()
    time.sleep(${delayMs} / 1000)
`,
    { mode: 0o755 },
  );
  return p;
}

/** Sahte model dizini: yalnızca varlık denetimi için dosyalar. */
function dummyModel(dir: string) {
  const m = join(dir, "model");
  mkdirSync(m, { recursive: true });
  for (const f of ["config.json", "tokenizer.json", "earlybird.safetensors"]) writeFileSync(join(m, f), "x");
  return m;
}

function earEnv(dir: string, extra: Record<string, string> = {}) {
  return {
    ...OFF,
    YAREN_VOICE_PYTHON: fakeWorker(dir),
    YAREN_VOICE_MIC_CMD: fakeMic(dir),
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
