/**
 * Wake dinleyici: "hey" deyince uyandırır.
 * Akış: pw-record (varsayılan PipeWire kaynağı; isteğe bağlı YAREN_WAKE_MIC_TARGET) → wake_worker.py (openWakeWord, ONNX)
 * Ses bu makineden çıkmaz. Kapatmak: YAREN_WAKE=0, eşik: YAREN_WAKE_THRESHOLD.
 */
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DATA_DIR } from "./config";

const DEFAULT_WORKER = join(import.meta.dir, "voice", "wake_worker.py");
const DEFAULT_REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const MODEL_NAMES = ["hey.onnx", "hey_jarvis_v0.1.onnx"];

export type WakeMissing = { kind: "python" | "model" | "worker"; checked: string[] };

export type WakePaths = {
  ok: boolean;
  python: string | null;
  model: string | null;
  worker: string | null;
  missing: WakeMissing[];
};

export type ResolveWakeOpts = {
  env?: Record<string, string | undefined>;
  dataDir?: string;
  repoRoot?: string;
  worker?: string;
  exists?: (path: string) => boolean;
  listDir?: (path: string) => string[];
};

function defaultListDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

function bundledModelsForPython(pythonPath: string | null, listDir: (p: string) => string[]): string[] {
  if (!pythonPath) return [];
  const venvDir = dirname(dirname(pythonPath));
  const libDir = join(venvDir, "lib");
  const out: string[] = [];
  for (const entry of listDir(libDir)) {
    if (!entry.startsWith("python")) continue;
    for (const name of MODEL_NAMES) {
      out.push(join(libDir, entry, "site-packages", "openwakeword", "resources", "models", name));
    }
  }
  return out;
}

/**
 * Wake Python, ONNX model ve worker yollarını çözümler:
 *  - python: YAREN_WAKE_PYTHON → <DATA_DIR>/voice-wake/venv/bin/python → <repo>/.venv/bin/python
 *  - model : YAREN_WAKE_MODEL → <DATA_DIR>/voice-wake/models/{hey.onnx,hey_jarvis_v0.1.onnx}
 *            → kullanılan venv içindeki openwakeword/resources/models/{hey.onnx,hey_jarvis_v0.1.onnx}
 * Açık env override verildiyse fallback'e düşülmez; eksikse nedeni açıkça raporlanır.
 */
export function resolveWakePaths(opts: ResolveWakeOpts = {}): WakePaths {
  const env = opts.env ?? process.env;
  const dataDir = opts.dataDir ?? DATA_DIR;
  const repoRoot = opts.repoRoot ?? DEFAULT_REPO_ROOT;
  const workerPath = opts.worker ?? DEFAULT_WORKER;
  const exists = opts.exists ?? existsSync;
  const listDir = opts.listDir ?? defaultListDir;

  const explicitPy = env.YAREN_WAKE_PYTHON?.trim();
  const pyCandidates = explicitPy
    ? [explicitPy]
    : [
        join(dataDir, "voice-wake", "venv", "bin", "python"),
        join(repoRoot, ".venv", "bin", "python"),
      ];
  const python = pyCandidates.find((p) => exists(p)) ?? null;

  const explicitModel = env.YAREN_WAKE_MODEL?.trim();
  const modelCandidates = explicitModel
    ? [explicitModel]
    : [
        ...MODEL_NAMES.map((name) => join(dataDir, "voice-wake", "models", name)),
        ...bundledModelsForPython(python, listDir),
      ];
  const model = modelCandidates.find((p) => exists(p)) ?? null;

  const worker = exists(workerPath) ? workerPath : null;

  const missing: WakeMissing[] = [];
  if (!python) missing.push({ kind: "python", checked: pyCandidates });
  if (!model) missing.push({ kind: "model", checked: modelCandidates });
  if (!worker) missing.push({ kind: "worker", checked: [workerPath] });

  return { ok: missing.length === 0, python, model, worker, missing };
}

/** Eksik wake bileşenlerini tek satır log mesajına çevirir. */
export function formatWakeUnavailable(missing: WakeMissing[]): string {
  const detail = missing.map((m) => `${m.kind} (${m.checked.join(" | ")})`).join(", ");
  return `[wake] wake kapalı — eksik: ${detail}`;
}

let stopped = false;
let generation = 0;
let curMic: ReturnType<typeof Bun.spawn> | null = null;
let curWorker: ReturnType<typeof Bun.spawn> | null = null;

async function drainWakeStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
  const dec = new TextDecoder();
  let buf = "";
  try {
    for await (const chunk of stream) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) console.log(`[wake] stderr: ${line}`);
      }
    }
    const tail = (buf + dec.decode()).trim();
    if (tail) console.log(`[wake] stderr: ${tail}`);
  } catch { /* worker stderr kapanınca akış biter */ }
}

export function startWake(onWake: (score: number) => void): void {
  if (process.env.YAREN_WAKE === "0") return;
  const paths = resolveWakePaths();
  if (!paths.ok || !paths.python || !paths.model || !paths.worker) {
    console.log(formatWakeUnavailable(paths.missing));
    return;
  }
  const { python, model, worker: workerScript } = paths;
  stopped = false;
  const gen = ++generation;
  const threshold = process.env.YAREN_WAKE_THRESHOLD || "0.3";
  const debug = process.env.YAREN_WAKE_DEBUG === "1";
  console.log(`[wake] açılıyor python=${python} model=${model} eşik=${threshold}`);
  const run = async () => {
    while (!stopped && gen === generation) {
      try {
        const target = process.env.YAREN_WAKE_MIC_TARGET?.trim();
        const micArgs = ["pw-record", ...(target ? ["--target", target] : []), "--rate", "16000", "--channels", "1", "--format", "s16", "--raw", "-"];
        const mic = Bun.spawn(micArgs, {
          stdout: "pipe", stderr: "ignore",
        });
        curMic = mic;
        const worker = Bun.spawn([python, workerScript, "--model", model, "--threshold", threshold], {
          stdin: "pipe", stdout: "pipe", stderr: debug ? "pipe" : "ignore",
        });
        if (debug && worker.stderr && typeof worker.stderr !== "number") {
          void drainWakeStderr(worker.stderr);
        }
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
            if (stopped || gen !== generation) break;
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            try {
              const e = JSON.parse(line);
              if (e.ev === "ready") console.log(`[wake] dinliyor model=${e.model} eşik=${e.threshold}`);
              else if (e.ev === "score" && debug) console.log(`[wake] skor=${(Number(e.score) || 0).toFixed(2)}`);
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
