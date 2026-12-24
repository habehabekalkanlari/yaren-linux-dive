/**
 * Daemon HTTP/SSE yardımcıları ve köken/gövde güvenlik kontrolleri.
 */
import { ALLOWED_HOSTS, ALLOWED_ORIGINS } from "./config";

export const json = (data: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders },
  });

export const bad = (message: string, status = 400) => json({ error: message }, status);

export class BadJsonError extends Error {
  constructor() {
    super("Geçersiz JSON gövdesi");
  }
}

/** İstek gövdesini JSON olarak okur; boş gövde → {}, bozuk JSON → BadJsonError (400). */
export async function body<T = any>(req: Request): Promise<T> {
  const raw = await req.text();
  if (!raw.trim()) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new BadJsonError();
  }
}

/** Kısa korelasyon kimliği (istemci verdiyse güvenli karakterlerle koru, yoksa üret). */
export function resolveRequestId(req: Request): string {
  const incoming = (req.headers.get("x-request-id") ?? "").trim();
  if (/^[A-Za-z0-9._-]{4,64}$/.test(incoming)) return incoming;
  return crypto.randomUUID().slice(0, 12);
}

/**
 * SSE yanıtı. persistent=false ise run() bitince akış kapanır (/chat/stream).
 * İstemci bağlantıyı keserse (Durdur / sekme kapandı) onClose çağrılır → AbortController.abort().
 */
export function sse(
  run: (emit: (ev: string, data: unknown) => void) => Promise<void> | void,
  opts: { persistent?: boolean; onClose?: () => void } = {},
) {
  const enc = new TextEncoder();
  let closed = false;
  let ping: ReturnType<typeof setInterval> | undefined;
  const close = (ctrl?: ReadableStreamDefaultController<Uint8Array>) => {
    if (closed) return;
    closed = true;
    if (ping) clearInterval(ping);
    opts.onClose?.();
    try {
      ctrl?.close();
    } catch { /* akış zaten kapanmış olabilir */ }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      const emit = (ev: string, data: unknown) => {
        if (closed) return;
        try {
          ctrl.enqueue(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          close();
        }
      };
      ping = setInterval(() => emit("ping", {}), 15_000);
      emit("open", {});
      void (async () => {
        try {
          await run(emit);
        } catch (e) {
          emit("error", { message: (e as Error).message });
          emit("done", { reason: "error" });
        }
        if (!opts.persistent) close(ctrl);
      })();
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}

/** Güvenlik: köken / host kontrolü (DNS rebinding + CSRF). */
export function guard(req: Request): Response | null {
  const host = req.headers.get("host") ?? "";
  if (!ALLOWED_HOSTS.has(host)) return bad("Yerel olmayan host reddedildi", 403);
  const origin = req.headers.get("origin");
  if (origin && !ALLOWED_ORIGINS.has(origin)) return bad("Köken reddedildi", 403);
  return null;
}

/** Gövdeli istekler JSON olmalı (basit cross-origin form POST'u engellenir). Auth'tan sonra çağrılır. */
export function guardBody(req: Request): Response | null {
  if (!["GET", "HEAD", "OPTIONS", "DELETE"].includes(req.method)) {
    const ct = req.headers.get("content-type") ?? "";
    const baseCt = ct.split(";")[0].trim().toLowerCase();
    // Tek istisna: ses kaydı ham ikili gelir.
    const isVoice = new URL(req.url).pathname === "/voice/transcribe" && baseCt === "application/octet-stream";
    if (!ct.includes("application/json") && !isVoice) return bad("Content-Type application/json olmalı", 415);
  }
  return null;
}
