/** Daemon istemcisi — sadece 127.0.0.1:4096 (aynı köken). */
export const BASE = location.protocol === "file:" ? "http://127.0.0.1:4096" : "";
export const WS_BASE = BASE ? BASE.replace(/^http/, "ws") : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const r = await fetch(BASE + path, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: opts.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok && !(data && typeof data === "object" && "ok" in data)) throw new ApiError(r.status, data?.error ?? `HTTP ${r.status}`);
  return data as T;
}

export type SseHandler = (event: string, data: any) => void;

/** POST + SSE okuma (EventSource POST desteklemez). signal.abort() → bağlantı kesilir → daemon modeli durdurur. */
export async function postStream(path: string, body: unknown, onEvent: SseHandler, signal: AbortSignal) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok || !r.body) {
    const j = await r.json().catch(() => ({}));
    throw new ApiError(r.status, j.error ?? `HTTP ${r.status}`);
  }
  await readSse(r.body, onEvent, signal);
}

async function readSse(body: ReadableStream<Uint8Array>, onEvent: SseHandler, signal: AbortSignal) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let ev = "message";
        let data = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) ev = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (ev === "ping" || ev === "open") continue;
        try {
          onEvent(ev, data ? JSON.parse(data) : {});
        } catch {}
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Kalıcı olay kanalı (/events) — otomatik yeniden bağlanır. */
export function subscribe(onEvent: SseHandler, onStatus: (up: boolean) => void) {
  let ctrl = new AbortController();
  let stopped = false;
  const loop = async () => {
    while (!stopped) {
      ctrl = new AbortController();
      try {
        const r = await fetch(BASE + "/events", { signal: ctrl.signal });
        if (!r.ok || !r.body) throw new Error();
        onStatus(true);
        await readSse(r.body, onEvent, ctrl.signal);
      } catch {}
      if (stopped) break;
      onStatus(false);
      await new Promise((res) => setTimeout(res, 1500));
    }
  };
  loop();
  return () => {
    stopped = true;
    ctrl.abort();
  };
}
