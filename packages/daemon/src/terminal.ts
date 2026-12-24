import { existsSync } from "node:fs";
import { HOME_DIR } from "./config";
import { cleanEnv } from "./sandbox";

/**
 * Zsh terminali — Bun'ın yerleşik PTY'si (node-pty muadili, native derleme gerektirmez).
 * Kullanıcının kendi terminalidir; ajan buraya yazmaz.
 * Çıkış tamponu sınırlı (256KB) — düşük RAM.
 */
type Listener = (data: Uint8Array | null) => void;
type Term = {
  id: string;
  cwd: string;
  proc: ReturnType<typeof Bun.spawn>;
  terminal: { write(d: string): number; resize(c: number, r: number): void; close(): void };
  buffer: Uint8Array[];
  bufSize: number;
  listeners: Set<Listener>;
  exited: boolean;
};

const MAX_BUF = 256 * 1024;
const MAX_TERMS = 4;
const terms = new Map<string, Term>();

export function createTerminal(opts: { cwd?: string; cols?: number; rows?: number }) {
  if (terms.size >= MAX_TERMS) {
    const oldest = [...terms.values()].find((t) => t.exited) ?? [...terms.values()][0];
    killTerminal(oldest.id);
  }
  const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : HOME_DIR;
  const id = crypto.randomUUID().slice(0, 12);
  const shell = Bun.which("zsh") ?? process.env.SHELL ?? "/bin/bash";
  const t = { id, cwd, buffer: [], bufSize: 0, listeners: new Set(), exited: false } as unknown as Term;
  // Ctrl+C: istemciden gelen \x03 PTY'ye ham yazılır; çekirdek satır disiplini ön plandaki sürece SIGINT gönderir.
  const args = process.env.YAREN_SHELL_ARGS ? process.env.YAREN_SHELL_ARGS.split(" ") : ["-l"];
  const proc = Bun.spawn([shell, ...args], {
    cwd,
    env: cleanEnv({ TERM: "xterm-256color", COLORTERM: "truecolor", YAREN_TERMINAL: "1" }),
    terminal: {
      cols: opts.cols ?? 100,
      rows: opts.rows ?? 30,
      data(_term, data) {
        const chunk = new Uint8Array(data);
        t.buffer.push(chunk);
        t.bufSize += chunk.byteLength;
        while (t.bufSize > MAX_BUF && t.buffer.length > 1) t.bufSize -= t.buffer.shift()!.byteLength;
        for (const l of t.listeners) l(chunk);
      },
    },
  });
  t.proc = proc;
  t.terminal = (proc as unknown as { terminal: Term["terminal"] }).terminal;
  proc.exited.then(() => {
    t.exited = true;
    for (const l of t.listeners) l(null);
  });
  terms.set(id, t);
  return { id, cwd, shell };
}

export function getTerminal(id: string) {
  return terms.get(id);
}

export function attach(id: string, l: Listener) {
  const t = terms.get(id);
  if (!t) return null;
  t.listeners.add(l);
  for (const chunk of t.buffer) l(chunk); // geçmiş çıktı
  if (t.exited) l(null);
  return () => t.listeners.delete(l);
}

export function writeTerminal(id: string, data: string) {
  const t = terms.get(id);
  if (t && !t.exited) t.terminal.write(data);
}

export function resizeTerminal(id: string, cols: number, rows: number) {
  const t = terms.get(id);
  if (t && !t.exited && cols > 0 && rows > 0) t.terminal.resize(Math.min(cols, 500), Math.min(rows, 200));
}

export function killTerminal(id: string) {
  const t = terms.get(id);
  if (!t) return;
  for (const l of [...t.listeners]) l(null); // bağlı WebSocket'ler temiz kapansın (1000)
  t.listeners.clear();
  try { t.proc.kill(); } catch { /* süreç zaten kapanmış olabilir */ }
  try { t.terminal.close(); } catch { /* terminal zaten kapanmış olabilir */ }
  terms.delete(id);
}

export function killAllTerminals() {
  for (const id of [...terms.keys()]) killTerminal(id);
}

/** Açık PTY oturumlarının özeti (izleme / test). */
export function listTerminals() {
  return [...terms.values()].map((t) => ({ id: t.id, cwd: t.cwd, exited: t.exited, listeners: t.listeners.size }));
}
