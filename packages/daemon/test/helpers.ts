import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "../../..");

/** Gerçek fetch (otomatik token eklemez) — tokensız/yanlış token testleri için. */
export const rawFetch: typeof fetch = globalThis.fetch.bind(globalThis);

/** Test istemcisi token'ı kendi geçici veri dizinindeki dosyadan okur; daemon origin'ine otomatik ekler. */
const tokensByOrigin = new Map<string, string>();
const g = globalThis as any;
if (!g.__yarenAuthFetch) {
  g.__yarenAuthFetch = rawFetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    try {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
      if (rawUrl) {
        const origin = new URL(rawUrl).origin;
        const token = tokensByOrigin.get(origin);
        const headers =
          init?.headers instanceof Headers
            ? init.headers
            : new Headers(init?.headers ?? (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined));
        if (token && !headers.has("authorization")) {
          headers.set("authorization", `Bearer ${token}`);
          if (input instanceof Request && init === undefined) input = new Request(input, { headers });
          else init = { ...(init ?? {}), headers };
        }
      }
    } catch { /* token yoksa başlık eklenmez */ }
    return rawFetch(input, init);
  }) as typeof fetch;
}

/** Daemon'u yalıtılmış veri dizini ve test portlarıyla ayrı süreçte başlat. */
export async function startDaemon(opts: { port: number; providerPorts: [number, number, number]; env?: Record<string, string> }) {
  const data = opts.env?.YAREN_DATA_DIR ?? mkdtempSync(join(tmpdir(), "yaren-test-"));
  // Worktree kökü veri dizininin DIŞINDA (gerçek kurulumdaki ~/Yaren-Worktrees gibi).
  // Veri dizini (.env, dive.db) ajan yazmalarına kapalıdır.
  const worktreeRoot = opts.env?.YAREN_WORKTREE_ROOT ?? mkdtempSync(join(tmpdir(), "yaren-wt-"));
  // Test izolasyonu: daemon çalıştığı makinenin masaüstü oturumunu MİRAS ALMAZ.
  // (Geliştirme makinesi Hyprland ise HYPRLAND_INSTANCE_SIGNATURE miras alınır, sürücü seçimi sessizce
  //  hyprctl'e kayar ve ydotool çağrıları hiç üretilmez.) Yalnızca test açıkça verirse kalır.
  const env: Record<string, string> = {
    ...process.env,
    YAREN_PORT: String(opts.port),
    YAREN_DATA_DIR: data,
    YAREN_WORKTREE_ROOT: worktreeRoot,
    YAREN_PROVIDER_PORTS: opts.providerPorts.join(","),
    // Testlerde otomatik Piper konuşması kapalı (gerçek ses çıkmaz; tts.test.ts kendi sahte binlerini kullanır)
    YAREN_TTS: "0",
    // Testlerde gerçek Seda/Earlybird modeli ısıtılmasın; ısınma testleri açıkça açar
    YAREN_VOICE_PREWARM: "0",
    ...opts.env,
  };
  // Masaüstü oturumu sızdırmaz: yalnızca test açıkça verdiyse Hyprland sayılır.
  if (!opts.env?.HYPRLAND_INSTANCE_SIGNATURE) delete env.HYPRLAND_INSTANCE_SIGNATURE;
  const proc = Bun.spawn(["bun", join(ROOT, "packages/daemon/src/server.ts")], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
    env,
  });
  const base = `http://127.0.0.1:${opts.port}`;
  const origin = new URL(base).origin;
  const tokenFile = join(data, "token");
  let token = "";
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    // Token dosyası daemon ilk açılışta üretilir; test istemcisi oradan okur.
    if (!token && existsSync(tokenFile)) {
      try {
        token = readFileSync(tokenFile, "utf8").trim();
      } catch { /* token dosyası henüz yazılmamış olabilir */ }
      if (token) tokensByOrigin.set(origin, token);
    }
    // Tokenlı istek başarılıysa bu, aradığımız veri dizinindeki daemon'dur (başka daemon 401 döner).
    if (token) {
      try {
        const r = await fetch(`${base}/sessions`, { headers: { authorization: `Bearer ${token}` } });
        if (r.ok) ready = true;
      } catch { /* daemon henüz hazır değil */ }
    }
    if (!ready) await Bun.sleep(100);
  }
  if (!ready) {
    proc.kill();
    const err = await new Response(proc.stderr as ReadableStream).text().catch(() => "");
    throw new Error(`Test daemon'u port ${opts.port}'da başlamadı (port başka süreçte olabilir). stderr: ${err.slice(0, 400)}`);
  }
  return {
    base,
    data,
    token,
    worktreeRoot,
    proc,
    async stop() {
      proc.kill();
      await proc.exited;
      if (tokensByOrigin.get(origin) === token) tokensByOrigin.delete(origin);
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

/** Git deposu kur (tek commit). */
export function makeRepo(files: Record<string, string>) {
  const { mkdtempSync, writeFileSync } = require("node:fs") as typeof import("node:fs");
  const repo = mkdtempSync(join(tmpdir(), "yaren-repo-"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, ...a], { env });
  git("init", "-q", "-b", "main");
  for (const [f, c] of Object.entries(files)) writeFileSync(join(repo, f), c);
  git("add", ".");
  git("commit", "-q", "-m", "ilk");
  return repo;
}

/** Model cevabı olarak file_write eylemi üreten metin. */
export const writeAction = (path: string, content: string, note = "Değiştiriyorum.") =>
  `${note}\n\`\`\`action\n${JSON.stringify({ action: "file_write", path, content })}\n\`\`\``;

/** Ollama'yı taklit eden yerel sahte sunucu. Yavaş akar ki Durdur test edilebilsin. */
export function fakeOllama(port: number, opts: { reply: string | ((model: string) => string); delayMs?: number; tokens?: number; models?: string[]; chunks?: string[]; thinking?: string }) {
  let aborted = 0;
  let served = 0;
  const bodies: any[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/tags") return Response.json({ models: (opts.models ?? ["sahte:4b"]).map((name) => ({ name })) });
      const reqBody = url.pathname === "/api/chat" ? await req.json() : null;
      if (reqBody) bodies.push(reqBody);
      const reply = typeof opts.reply === "function" ? opts.reply(reqBody?.model ?? "", bodies.length) : opts.reply;
      if (url.pathname === "/api/chat") {
        served++;
        const enc = new TextEncoder();
        // akış parçaları: sırayla. thinking alanı varsa ilk karede ayrı gelir (Ollama thinking modelleri gibi)
        const seq: { content?: string; thinking?: string }[] = [];
        if (opts.thinking) seq.push({ thinking: opts.thinking });
        if (opts.chunks) for (const c of opts.chunks) seq.push({ content: c });
        else {
          const n = opts.tokens ?? 1;
          for (let k = 0; k < n; k++) seq.push({ content: n === 1 ? String(reply) : `${reply}${k} ` });
        }
        let i = 0;
        let timer: ReturnType<typeof setInterval>;
        const stream = new ReadableStream({
          start(c) {
            timer = setInterval(() => {
              if (i < seq.length) {
                const f = seq[i];
                c.enqueue(
                  enc.encode(JSON.stringify({ message: { content: f.content ?? "", ...(f.thinking ? { thinking: f.thinking } : {}) }, done: false }) + "\n"),
                );
                i++;
              } else {
                c.enqueue(enc.encode(JSON.stringify({ done: true, prompt_eval_count: 100, eval_count: seq.length }) + "\n"));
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
    /** Modele giden /api/chat istek gövdesi (mesajlar, ekler) — sırayla. */
    bodies,
    get aborted() {
      return aborted;
    },
    get served() {
      return served;
    },
    stop: () => server.stop(true),
  };
}
