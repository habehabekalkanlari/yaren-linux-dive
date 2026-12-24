import type { Deps, runChat } from "./agent";
import type { ChatSpeak } from "./chat-speak";

/**
 * Arka planda sohbet başlat (zamanlanmış görev, sesli komut). /chat/stream ile aynı yol:
 * aynı izin kartları, aynı dry-run. Olaylar /events'e yayınlanır.
 * Tek örnek createBackgroundChat() ile kurulur; scheduler callback aynı fonksiyonu çağırır.
 */
type RunningMap = {
  has(id: string): boolean;
  set(id: string, ctrl: AbortController): unknown;
  get(id: string): AbortController | undefined;
  delete(id: string): unknown;
};

export type BackgroundChatDeps = {
  sessions: {
    running: RunningMap;
    changed(): void;
    snapshot(id: string): Promise<unknown>;
  };
  chatDeps: Deps;
  runChat: typeof runChat;
  chatSpeak: ChatSpeak;
  broadcast: (ev: string, data: unknown) => void;
};

export type BackgroundChat = (sessionId: string, text: string, origin: "voice" | "schedule") => Promise<void>;

export function createBackgroundChat(deps: BackgroundChatDeps): BackgroundChat {
  const { sessions, chatDeps, runChat, chatSpeak, broadcast } = deps;

  return async function runInBackground(sessionId, text, origin) {
    if (sessions.running.has(sessionId)) throw new Error("Bu oturumda zaten çalışan bir istek var");
    const ctrl = new AbortController();
    sessions.running.set(sessionId, ctrl);
    sessions.changed();
    chatSpeak.start(sessionId);
    try {
      await runChat(
        chatDeps,
        { session: sessionId, text, origin },
        (ev, data) => {
          broadcast(`chat:${ev}`, { session: sessionId, ...(data as object) });
          chatSpeak.event(sessionId, ev, data);
        },
        ctrl.signal,
      );
    } finally {
      chatSpeak.end(sessionId);
      if (sessions.running.get(sessionId) === ctrl) sessions.running.delete(sessionId);
      await sessions.snapshot(sessionId).catch(() => {});
      sessions.changed();
    }
  };
}
