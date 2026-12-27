import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatWakeUnavailable, resolveWakePaths, startWake, stopWake } from "../src/voice-wake";

const DATA = "/tmp/fake-data";
const REPO = "/tmp/fake-repo";
const WORKER = "/tmp/fake-repo/packages/daemon/src/voice/wake_worker.py";

function fakeFs(files: string[], dirs: Record<string, string[]> = {}) {
  const fileSet = new Set(files);
  return {
    exists: (p: string) => fileSet.has(p),
    listDir: (p: string) => dirs[p] ?? [],
  };
}

describe("voice-wake — yol çözümleme ve loglama", () => {
  test("DATA_DIR altındaki voice-wake yollarını öncelikli seçer", () => {
    const py = join(DATA, "voice-wake", "venv", "bin", "python");
    const model = join(DATA, "voice-wake", "models", "hey.onnx");
    const fs = fakeFs([py, model, WORKER]);

    const r = resolveWakePaths({ env: {}, dataDir: DATA, repoRoot: REPO, worker: WORKER, ...fs });
    expect(r.ok).toBe(true);
    expect(r.python).toBe(py);
    expect(r.model).toBe(model);
    expect(r.worker).toBe(WORKER);
    expect(r.missing).toEqual([]);
  });

  test("hey.onnx yoksa DATA_DIR altındaki hey_jarvis_v0.1.onnx modelini seçer", () => {
    const py = join(DATA, "voice-wake", "venv", "bin", "python");
    const model = join(DATA, "voice-wake", "models", "hey_jarvis_v0.1.onnx");
    const fs = fakeFs([py, model, WORKER]);

    const r = resolveWakePaths({ env: {}, dataDir: DATA, repoRoot: REPO, worker: WORKER, ...fs });
    expect(r.ok).toBe(true);
    expect(r.model).toBe(model);
  });

  test("DATA_DIR/voice-wake yoksa repo .venv python ve openwakeword bundled modeline düşer", () => {
    const py = join(REPO, ".venv", "bin", "python");
    const libDir = join(REPO, ".venv", "lib");
    const model = join(libDir, "python3.14", "site-packages", "openwakeword", "resources", "models", "hey_jarvis_v0.1.onnx");
    const fs = fakeFs([py, model, WORKER], { [libDir]: ["python3.14"] });

    const r = resolveWakePaths({ env: {}, dataDir: DATA, repoRoot: REPO, worker: WORKER, ...fs });
    expect(r.ok).toBe(true);
    expect(r.python).toBe(py);
    expect(r.model).toBe(model);
  });

  test("Açık YAREN_WAKE_PYTHON / YAREN_WAKE_MODEL override yoksa fallback'e düşmez, net eksik raporlar", () => {
    const repoPy = join(REPO, ".venv", "bin", "python");
    const fs = fakeFs([repoPy, WORKER]);

    const r = resolveWakePaths({
      env: { YAREN_WAKE_PYTHON: "/yok/python", YAREN_WAKE_MODEL: "/yok/model.onnx" },
      dataDir: DATA,
      repoRoot: REPO,
      worker: WORKER,
      ...fs,
    });
    expect(r.ok).toBe(false);
    expect(r.missing.map((m) => m.kind)).toEqual(["python", "model"]);
    const msg = formatWakeUnavailable(r.missing);
    expect(msg).not.toContain("\n");
    expect(msg).toContain("python");
    expect(msg).toContain("/yok/python");
    expect(msg).toContain("model");
    expect(msg).toContain("/yok/model.onnx");
  });

  test("Mevcut repo ortamında gerçek .venv python ve hey_jarvis_v0.1.onnx bulunur", () => {
    const r = resolveWakePaths({ env: {} });
    expect(r.ok).toBe(true);
    expect(r.python).toContain(".venv/bin/python");
    expect(r.model).toContain("hey_jarvis_v0.1.onnx");
  });

  test("startWake: eksik modelde tek satır net neden loglar; açılınca açık olduğunu loglar", () => {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
    try {
      const prevWake = process.env.YAREN_WAKE;
      const prevModel = process.env.YAREN_WAKE_MODEL;
      delete process.env.YAREN_WAKE;
      process.env.YAREN_WAKE_MODEL = "/olmayan/hey.onnx";
      startWake(() => {});
      expect(logs.length).toBe(1);
      expect(logs[0]).toContain("[wake]");
      expect(logs[0]).toContain("model");
      expect(logs[0]).toContain("/olmayan/hey.onnx");
      expect(logs[0]).not.toContain("\n");

      logs.length = 0;
      delete process.env.YAREN_WAKE_MODEL;
      process.env.YAREN_WAKE = "1";
      startWake(() => {});
      stopWake();
      expect(logs.some((l) => l.includes("[wake]") && l.includes("açılıyor") && l.includes("hey_jarvis_v0.1.onnx"))).toBe(true);

      if (prevWake === undefined) delete process.env.YAREN_WAKE;
      else process.env.YAREN_WAKE = prevWake;
      if (prevModel === undefined) delete process.env.YAREN_WAKE_MODEL;
      else process.env.YAREN_WAKE_MODEL = prevModel;
    } finally {
      console.log = origLog;
      stopWake();
    }
  });

  test("wake_worker process_stream: YAREN_WAKE_DEBUG=1 saniyede bir en yüksek skoru yayar, kapalıyken yaymaz", async () => {
    const paths = resolveWakePaths({ env: {} });
    expect(paths.ok).toBe(true);
    const workerDir = join(import.meta.dir, "..", "src", "voice");
    const driver = [
      "import io, json, os, sys",
      `sys.path.insert(0, ${JSON.stringify(workerDir)})`,
      "import wake_worker",
      "scores = [0.05]*5 + [0.27] + [0.10]*7 + [0.03]*5 + [0.42] + [0.08]*7",
      "class FakeModel:",
      "    def __init__(self):",
      "        self.i = 0",
      "    def predict(self, _samples):",
      "        v = scores[self.i] if self.i < len(scores) else 0.0",
      "        self.i += 1",
      "        return {'hey': v}",
      "buf = b'\\x00' * (wake_worker.CHUNK_BYTES * len(scores))",
      "def run_case(val):",
      "    if val is None: os.environ.pop('YAREN_WAKE_DEBUG', None)",
      "    else: os.environ['YAREN_WAKE_DEBUG'] = val",
      "    out = io.StringIO()",
      "    orig_out, orig_in = sys.stdout, sys.stdin",
      "    sys.stdout = out",
      "    sys.stdin = type('S', (), {'buffer': io.BytesIO(buf)})()",
      "    try:",
      "        wake_worker.process_stream(FakeModel(), 0.9)",
      "    finally:",
      "        sys.stdout, sys.stdin = orig_out, orig_in",
      "    return [json.loads(l) for l in out.getvalue().splitlines() if l.strip() and json.loads(l)['ev'] == 'score']",
      "print(json.dumps({'on': run_case('1'), 'off': run_case('0'), 'unset': run_case(None)}))",
    ].join("\n");

    const proc = Bun.spawn([paths.python!, "-c", driver], { stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    const err = await new Response(proc.stderr).text();
    const code = await proc.exited;
    expect(code, err).toBe(0);
    const res = JSON.parse(out.trim());
    expect(res.on.length).toBe(2);
    expect(res.on[0].score).toBeCloseTo(0.27, 4);
    expect(res.on[1].score).toBeCloseTo(0.42, 4);
    expect(res.off).toEqual([]);
    expect(res.unset).toEqual([]);
  });

  test("startWake: debug=1 iken [wake] skor=0.xx ve worker stderr daemon loguna düşer; debug=0 iken skor loglanmaz", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-wake-test-"));
    const fakePy = join(dir, "fake-py");
    const fakeModel = join(dir, "model.onnx");
    writeFileSync(fakeModel, "");
    writeFileSync(
      fakePy,
      [
        "#!/usr/bin/env bash",
        'echo "worker stderr test" >&2',
        'echo \'{"ev":"ready","model":"fake.onnx","threshold":0.3}\'',
        'echo \'{"ev":"score","t":1.04,"score":0.2345}\'',
        "sleep 0.05",
      ].join("\n"),
    );
    chmodSync(fakePy, 0o755);

    const runCase = async (debugVal: string) => {
      const logs: string[] = [];
      const origLog = console.log;
      const prev = {
        wake: process.env.YAREN_WAKE,
        py: process.env.YAREN_WAKE_PYTHON,
        model: process.env.YAREN_WAKE_MODEL,
        debug: process.env.YAREN_WAKE_DEBUG,
      };
      console.log = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
      try {
        process.env.YAREN_WAKE = "1";
        process.env.YAREN_WAKE_PYTHON = fakePy;
        process.env.YAREN_WAKE_MODEL = fakeModel;
        process.env.YAREN_WAKE_DEBUG = debugVal;
        startWake(() => {});
        await Bun.sleep(150);
        stopWake();
      } finally {
        console.log = origLog;
        stopWake();
        if (prev.wake === undefined) delete process.env.YAREN_WAKE;
        else process.env.YAREN_WAKE = prev.wake;
        if (prev.py === undefined) delete process.env.YAREN_WAKE_PYTHON;
        else process.env.YAREN_WAKE_PYTHON = prev.py;
        if (prev.model === undefined) delete process.env.YAREN_WAKE_MODEL;
        else process.env.YAREN_WAKE_MODEL = prev.model;
        if (prev.debug === undefined) delete process.env.YAREN_WAKE_DEBUG;
        else process.env.YAREN_WAKE_DEBUG = prev.debug;
      }
      return logs;
    };

    try {
      const debugLogs = await runCase("1");
      expect(debugLogs).toContain("[wake] skor=0.23");
      expect(debugLogs.some((l) => l.includes("[wake]") && l.includes("worker stderr test"))).toBe(true);

      const offLogs = await runCase("0");
      expect(offLogs.some((l) => l.includes("[wake] skor="))).toBe(false);
      expect(offLogs.some((l) => l.includes("worker stderr test"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
