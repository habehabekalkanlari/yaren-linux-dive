import type { Mode } from "../security";
import type { sse } from "../http";

/**
 * Events / SSE route'ları: POST /events/ticket, GET /events.
 * Abone kümesi (subscribers) ve broadcast server.ts'te tek örnek olarak yaşar; buraya enjekte edilir.
 * Auth (ticket istisnası), x-request-id ve guard kontrolleri server.ts start() içindedir.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type EventRouteDeps = {
  tickets: { issue(): unknown };
  subscribers: Set<(ev: string, data: unknown) => void>;
  sec: { readonly mode: Mode; readonly liveMode: boolean; pending(): unknown };
  sessions: { running: { keys(): IterableIterator<string> } };
  sse: typeof sse;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
};

export function registerEventRoutes(on: OnRoute, deps: EventRouteDeps) {
  const { tickets, subscribers, sec, sessions, sse, json } = deps;

  /* ---- SSE ticket: EventSource/başlık gönderemeyen istemciler için 30 sn geçerli, tek kullanımlık ---- */
  on("POST", "/events/ticket", () => json(tickets.issue()));

  on("GET", "/events", () => {
    let sub: ((ev: string, data: unknown) => void) | null = null;
    return sse(
      (emit) => {
        sub = emit;
        subscribers.add(emit);
        emit("hello", { mode: sec.mode, live: sec.liveMode, pending: sec.pending(), running: [...sessions.running.keys()] });
      },
      { persistent: true, onClose: () => void (sub && subscribers.delete(sub)) },
    );
  });
}
