import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, ENV_PATH, HOME_DIR } from "./config";
import { redact } from "./redact";

/**
 * Ajan komutları için bubblewrap sandbox:
 *  - ~/.config, ~/.ssh, ~/.gnupg boş tmpfs ile maskelenir (default DENY, kod seviyesinde)
 *  - ağ ad alanı ayrılır (--unshare-net): bulut/relay imkânsız
 *  - süreç daemon ölürse ölür
 * bwrap yoksa exec reddedilir (güvenli taraf).
 */
export function sandboxArgv(argv: string[], cwd: string): string[] {
  const bwrap = Bun.which("bwrap");
  if (!bwrap) throw new Error("bubblewrap (bwrap) kurulu değil — ajan komutları güvenli çalıştırılamaz");
  const masks = [".config", ".ssh", ".gnupg"]
    .map((d) => join(HOME_DIR, d))
    .filter((d) => existsSync(d))
    .flatMap((d) => ["--tmpfs", d]);
  // API anahtarı (.env) ve veri dizini (dive.db, audit.log) ajan komutlarına görünmez
  const secrets = [ENV_PATH].filter((f) => existsSync(f)).flatMap((f) => ["--ro-bind", "/dev/null", f]);
  const data = existsSync(DATA_DIR) ? ["--tmpfs", DATA_DIR] : [];
  return [bwrap, "--dev-bind", "/", "/", ...masks, ...data, ...secrets, "--unshare-net", "--die-with-parent", "--chdir", cwd, "--", ...argv];
}

const CLEAN_ENV_KEYS = ["PATH", "HOME", "LANG", "LC_ALL", "TERM", "USER", "SHELL", "XDG_RUNTIME_DIR"];

/** Ortam değişkenlerinden sırları ayıkla — çocuk süreç token göremez. */
export function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of CLEAN_ENV_KEYS) if (process.env[k]) env[k] = process.env[k]!;
  return { ...env, ...extra };
}

export async function sandboxExec(cmd: string, cwd: string, signal?: AbortSignal, timeoutMs = 60_000) {
  const proc = Bun.spawn(sandboxArgv(["/bin/bash", "-c", cmd], cwd), {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: cleanEnv(),
  });
  const kill = () => proc.kill();
  signal?.addEventListener("abort", kill, { once: true });
  const timer = setTimeout(kill, timeoutMs);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  signal?.removeEventListener("abort", kill);
  const cap = (s: string) => redact(s.length > 8000 ? s.slice(0, 8000) + "\n…(kısaltıldı)" : s);
  return { code, stdout: cap(stdout), stderr: cap(stderr) };
}
