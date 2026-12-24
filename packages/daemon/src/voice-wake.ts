/**
 * Wake dinleyici: "hey" deyince uyandırır.
 * Akış: pw-record (varsayılan PipeWire kaynağı; isteğe bağlı YAREN_WAKE_MIC_TARGET) → wake_worker.py (openWakeWord, hey.onnx)
 * Ses bu makineden çıkmaz. Kapatmak: YAREN_WAKE=0, eşik: YAREN_WAKE_THRESHOLD.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";

const WORKER = join(import.meta.dir, "voice", "wake_worker.py");
const PYTHON = process.env.YAREN_WAKE_PYTHON || join(DATA_DIR, "voice-wake", "venv", "bin", "python");
const MODEL = process.env.YAREN_WAKE_MODEL || join(DATA_DIR, "voice-wake", "models", "hey.onnx");

let stopped = false;
let generation = 0;
let curMic: ReturnType<typeof Bun.spawn> | null = null;
let curWorker: ReturnType<typeof Bun.spawn> | null = null;

export function startWake(onWake: (score: number) => void): void {
  if (process.env.YAREN_WAKE === "0") return;
  if (!existsSync(PYTHON) || !existsSync(MODEL) || !existsSync(WORKER)) {
    console.log("[wake] model/python yok, wake kapalı");
    return;
  }
  stopped = false;
  const gen = ++generation;
  const threshold = process.env.YAREN_WAKE_THRESHOLD || "0.3";
  const run = async () => {
    while (!stopped && gen === generation) {
      try {
        const target = process.env.YAREN_WAKE_MIC_TARGET?.trim();
        const micArgs = ["pw-record", ...(target ? ["--target", target] : []), "--rate", "16000", "--channels", "1", "--format", "s16", "--raw", "-"];
        const mic = Bun.spawn(micArgs, {
          stdout: "pipe", stderr: "ignore",
        });
        curMic = mic;
        const worker = Bun.spawn([PYTHON, WORKER, "--model", MODEL, "--threshold", threshold], {
          stdin: "pipe", stdout: "pipe", stderr: "ignore",
        });
        void (async () => {
          try {
            for await (const chunk of mic.stdout as AsyncIterable<Uint8Array>) {
              worker.stdin.write(chunk);
            }
          } catch { /* mikrofon/worker kapanınca akış biter */ }
          try { worker.stdin.end(); } catch { /* stdin zaten kapanmış olabilir */ }
        })();
        curWorker = worker;
        const dec = new TextDecoder();
        let buf = "";
        for await (const chunk of worker.stdout as AsyncIterable<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            try {
              const e = JSON.parse(line);
              if (e.ev === "ready") console.log(`[wake] dinliyor model=${e.model} eşik=${e.threshold}`);
              else if (e.ev === "wake") { console.log(`[wake] hey! skor=${e.score}`); onWake(Number(e.score) || 0); }
            } catch (e) { console.warn(`[wake] satır çözümlenemedi: ${(e as Error).message}`); }
          }
        }
        try { mic.kill(); } catch { /* süreç zaten kapanmış olabilir */ }
        try { worker.kill(); } catch { /* süreç zaten kapanmış olabilir */ }
        if (curMic === mic) curMic = null;
        if (curWorker === worker) curWorker = null;
      } catch (err) {
        console.log("[wake] hata", err);
      }
      if (!stopped && gen === generation) await Bun.sleep(3000);
    }
  };
  void run();
}

export function stopWake(): void {
  stopped = true;
  generation++;
  try { curMic?.kill(); } catch { /* süreç zaten kapanmış olabilir */ }
  try { curWorker?.kill(); } catch { /* süreç zaten kapanmış olabilir */ }
  curMic = null;
  curWorker = null;
}
