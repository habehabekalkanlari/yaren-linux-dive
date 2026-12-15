import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "../../..");

/** Daemon'u yalıtılmış veri dizini ve test portlarıyla ayrı süreçte başlat. */
export async function startDaemon(opts: { port: number; providerPorts: [number, number, number]; env?: Record<string, string> }) {
  const data = mkdtempSync(join(tmpdir(), "yaren-test-"));
  const proc = Bun.spawn(["bun", join(ROOT, "packages/daemon/src/server.ts")], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      YAREN_PORT: String(opts.port),
      YAREN_DATA_DIR: data,
      YAREN_WORKTREE_ROOT: join(data, "worktrees"),
      YAREN_PROVIDER_PORTS: opts.providerPorts.join(","),
      ...opts.env,
    },
  });
  const base = `http://127.0.0.1:${opts.port}`;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) break;
    } catch {}
    await Bun.sleep(100);
  }
  return {
    base,
    data,
    proc,
    async stop() {
      proc.kill();
      await proc.exited;
    },
    audit(): any[] {
      const f = join(data, "audit.log");
      return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    },
  };
}

export type Daemon = Awaited<ReturnType<typeof startDaemon>>;

export async function post(base: string, path: string, body: unknown, init: RequestInit = {}) {
  return fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...init });
}

/** SSE akışını olay listesine çevirir. */
export async function readSse(r: Response, onEvent?: (ev: string, data: any) => void, until?: (ev: string) => boolean) {
  const events: { ev: string; data: any }[] = [];
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  outer: while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = block.match(/^event: (.*)$/m)?.[1] ?? "message";
      const raw = block.match(/^data: (.*)$/m)?.[1] ?? "{}";
      const data = JSON.parse(raw);
      events.push({ ev, data });
      onEvent?.(ev, data);
      if (until?.(ev)) break outer;
    }
  }
  reader.cancel().catch(() => {});
  return events;
}

/** Ollama'yı taklit eden yerel sahte sunucu. Yavaş akar ki Durdur test edilebilsin. */
export function fakeOllama(port: number, opts: { reply: string; delayMs?: number; tokens?: number }) {
  let aborted = 0;
  let served = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/tags") return Response.json({ models: [{ name: "sahte:4b" }] });
      if (url.pathname === "/api/chat") {
        served++;
        const enc = new TextEncoder();
        const n = opts.tokens ?? 1;
        let i = 0;
        let timer: ReturnType<typeof setInterval>;
        const stream = new ReadableStream({
          start(c) {
            timer = setInterval(() => {
              if (i < n) {
                c.enqueue(enc.encode(JSON.stringify({ message: { content: n === 1 ? opts.reply : `${opts.reply}${i} ` }, done: false }) + "\n"));
                i++;
              } else {
                c.enqueue(enc.encode(JSON.stringify({ done: true, prompt_eval_count: 100, eval_count: n }) + "\n"));
                clearInterval(timer);
                c.close();
              }
            }, opts.delayMs ?? 5);
          },
          cancel() {
            aborted++;
            clearInterval(timer);
          },
        });
        return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
      }
      return new Response("yok", { status: 404 });
    },
  });
  return {
    server,
    get aborted() {
      return aborted;
    },
    get served() {
      return served;
    },
    stop: () => server.stop(true),
  };
}
