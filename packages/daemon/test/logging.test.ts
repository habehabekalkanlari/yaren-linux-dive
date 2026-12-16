import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "./helpers";
import { installLogCapture, logLine, rotateIfNeeded } from "../src/logging";

const PORTS = (b: number): [number, number, number] => [b, b + 1, b + 2];
const OFF = { YAREN_PROVIDER_PORTS: "1,1,1" };

describe("Tek log dosyası — logs/yaren.log", () => {
  test("daemon başlayınca <veri>/logs/yaren.log oluşur; zaman damgalı, tek biçimde; audit.log ayrı kalır", async () => {
    const data = mkdtempSync(join(tmpdir(), "yaren-log-"));
    const d = await startDaemon({ port: 14401, providerPorts: PORTS(14411), env: { ...OFF, YAREN_DATA_DIR: data } });
    try {
      const logPath = join(data, "logs", "yaren.log");
      expect(existsSync(logPath)).toBe(true);
      const text = readFileSync(logPath, "utf8");
      expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z INFO \[daemon\] yaren-linux-dive \d+\.\d+\.\d+ → http:\/\/127\.0\.0\.1:/m);
      // audit.log ayrı dosya (JSON Lines); yaren.log'a audit satırı karışmaz
      const auditLines = readFileSync(join(data, "audit.log"), "utf8").trim().split("\n");
      expect(() => JSON.parse(auditLines[0])).not.toThrow();
      expect(text).not.toContain('"eylem":"daemon"');
      // log dosyası sadece sahibine okunur
      const mode = (await Bun.file(logPath).stat()).mode & 0o777;
      expect(mode).toBe(0o600);
    } finally {
      await d.stop();
    }
  });

  test("log satırında sırlar maskelenir (API anahtarı, Bearer, JWT ham haliyle yazılmaz)", () => {
    const path = join(mkdtempSync(join(tmpdir(), "yaren-log-")), "yaren.log");
    logLine(
      "INFO",
      "test",
      "api_key=sk-abcdefghijklmnop123456 Authorization: Bearer abcdefghijklmnopqrstuvwxyz eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop",
      path,
    );
    const text = readFileSync(path, "utf8");
    expect(text).toContain("[GİZLİ]");
    expect(text).not.toContain("sk-abcdefghijklmnop123456");
    expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(text).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T.* INFO \[test\] /);
  });

  test("boyut sınırı aşılınca tek yedekle döner (yaren.log → yaren.log.1)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-log-"));
    const path = join(dir, "yaren.log");
    writeFileSync(path, "x".repeat(500));
    expect(rotateIfNeeded(path, 100)).toBe(true);
    expect(existsSync(`${path}.1`)).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(rotateIfNeeded(path, 100)).toBe(false); // dosya yok → bir şey yapmaz
  });

  test("installLogCapture: console.log/warn/error aynı biçimde dosyaya düşer; [kapsam] öneki tekrar etmez", () => {
    const path = join(mkdtempSync(join(tmpdir(), "yaren-log-")), "yaren.log");
    const uninstall = installLogCapture("daemon", { mirror: false, path });
    try {
      console.log("[daemon] merhaba");
      console.error(new Error("boom"));
      console.warn("uyarı", { n: 1 });
    } finally {
      uninstall();
    }
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z INFO \[daemon\] merhaba$/);
    expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z ERROR \[daemon\] Error: boom/);
    expect(lines[2]).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z WARN \[daemon\] uyarı \{"n":1\}$/);
    expect(readFileSync(path, "utf8")).not.toContain("] [daemon]");
  });
});
