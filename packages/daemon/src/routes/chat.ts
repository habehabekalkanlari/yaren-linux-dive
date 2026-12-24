import type { Deps, runChat } from "../agent";
import type { sse } from "../http";
import type { Sessions } from "../sessions";

/**
 * Sohbet route'ları: POST /chat/stream, POST /chat/stop.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 * Agent/model ve konuşma tamponu (chatSpeak*) yeniden kurulmaz; mevcut örnekler enjekte edilir.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type ChatRouteDeps = {
  sessions: Sessions;
  chatDeps: Deps;
  runChat: typeof runChat;
  sse: typeof sse;
  chatSpeakStart: (sessionId: string) => void;
  chatSpeakEvent: (sessionId: string, ev: string, data: unknown) => void;
  chatSpeakEnd: (sessionId: string) => void;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerChatRoutes(on: OnRoute, deps: ChatRouteDeps) {
  const { sessions, chatDeps, runChat, sse, chatSpeakStart, chatSpeakEvent, chatSpeakEnd, json, bad, body } = deps;

  on("POST", "/chat/stream", async (req) => {
    const b = await body(req);
    if (!b.session || typeof b.text !== "string") return bad("session ve text gerekli");
    if (!sessions.get(b.session)) return bad("Oturum yok", 404);
    if (sessions.running.has(b.session)) return bad("Bu oturumda zaten çalışan bir istek var", 409);
    const ctrl = new AbortController();
    sessions.running.set(b.session, ctrl);
    sessions.changed();
    chatSpeakStart(b.session);
    return sse(
      async (emit) => {
        try {
          const origin = b.origin === "voice" ? "voice" : undefined;
          await runChat(
            chatDeps,
            { session: b.session, text: b.text, capture: !!b.capture, origin, reasoning: b.reasoning },
            (ev, data) => {
              emit(ev, data);
              chatSpeakEvent(b.session, ev, data);
            },
            ctrl.signal,
          );
        } finally {
          chatSpeakEnd(b.session);
          if (sessions.running.get(b.session) === ctrl) sessions.running.delete(b.session);
          // Her durumda (bitti / Durdur / model yok / hata) session.json + diff.patch diske yazılır
          await sessions.snapshot(b.session).catch((e) => console.error(`[daemon] snapshot: ${(e as Error).message}`));
          sessions.changed();
        }
      },
      { onClose: () => ctrl.abort() }, // istemci bağlantıyı keserse (Durdur) model akışı da kesilir
    );
  });
  on("POST", "/chat/stop", async (req) => {
    const b = await body(req);
    const c = b.session ? sessions.running.get(b.session) : undefined;
    c?.abort();
    return json({ stopped: !!c });
  });
}
