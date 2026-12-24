import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PtyManager } from "../src/pty-manager";
import { httpError } from "../src/models";
import { startDaemon } from "./helpers";

const ROOT = join(import.meta.dir, "..", "..", "..");

/** Bir dosyada gövdesi tamamen boş (yorum dışında) catch bloğu var mı? */
function emptyCatches(src: string): number[] {
  const lines: number[] = [];
  const re = /catch\s*(\([^)]*\))?\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    while (i < src.length && depth > 0) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      i++;
    }
    const body = src.slice(start, i - 1).trim();
    if (body === "") lines.push(src.slice(0, m.index).split("\n").length);
  }
  return lines;
}

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "dist" || e === ".git") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, exts, out);
    else if (exts.some((x) => p.endsWith(x))) out.push(p);
  }
  return out;
}

describe("catch görünürlüğü — yapısal regresyon", () => {
  test("src ve masaüstü kodunda gövdesi boş catch bloğu kalmaz", () => {
    const dirs = [
      join(ROOT, "packages/daemon/src"),
      join(ROOT, "packages/ui/src"),
      join(ROOT, "packages/desktop"),
      join(ROOT, "packages/tts"),
    ];
    const offenders: string[] = [];
    for (const d of dirs) {
      for (const f of walk(d, [".ts", ".tsx", ".js", ".mjs"])) {
        const src = readFileSync(f, "utf8");
        for (const line of emptyCatches(src)) offenders.push(`${f.slice(ROOT.length + 1)}:${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("catch görünürlüğü — loglama davranışı", () => {
  test("PtyManager: bozuk kontrol mesajı hata fırlatmaz ve uyarı loglar", () => {
    const seen: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => void seen.push(a.map(String).join(" "));
    try {
      expect(() => new PtyManager().handleMessage("olmayan-terminal", "\u0000{bozuk")).not.toThrow();
    } finally {
      console.warn = orig;
    }
    expect(seen.some((s) => s.includes("[pty] kontrol mesajı çözümlenemedi"))).toBe(true);
  });

  test("httpError: JSON olmayan gövde ham metin olarak döner (davranış aynı)", async () => {
    const r = new Response("düz metin hata", { status: 502, statusText: "Bad Gateway" });
    const msg = await httpError(r);
    expect(msg).toContain("HTTP 502");
    expect(msg).toContain("düz metin hata");
  });

  test("/snap/test: bozuk JSON gövdesi 400 değil, req= bağlamıyla loglanır", async () => {
    const data = mkdtempSync(join(tmpdir(), "yaren-catch-"));
    const logPath = join(data, "yaren.log");
    const d = await startDaemon({
      port: 14981,
      providerPorts: [14982, 14983, 14984],
      env: {
        YAREN_SCHEDULER: "0",
        YAREN_BRIEFING: "0",
        YAREN_WAKE: "0",
        YAREN_SNAP_MIC: "0",
        YAREN_DATA_DIR: data,
        YAREN_LOG_PATH: logPath,
      },
    });
    try {
      const r = await fetch(`${d.base}/snap/test`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-id": "test-snap-01" },
        body: "{bozuk",
      });
      expect(r.status).not.toBe(400);
      // Log dosyasına yazılmasını bekle (konsol yakalama senkron olsa da dosya gecikmeli olabilir)
      let log = "";
      for (let i = 0; i < 30; i++) {
        try {
          log = readFileSync(logPath, "utf8");
        } catch {
          /* log dosyası henüz oluşmadı */
        }
        if (log.includes("/snap/test")) break;
        await Bun.sleep(50);
      }
      expect(log).toContain("req=test-snap-01");
      expect(log).toContain("/snap/test gövdesi okunamadı");
    } finally {
      await d.stop();
    }
  });
});
