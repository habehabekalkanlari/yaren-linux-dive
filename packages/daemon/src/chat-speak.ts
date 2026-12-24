/**
 * Sohbet cevabı seslendirme tamponu: token'ları oturum bazlı biriktir; bitince/hatada Piper ile oku + ada durumunu güncelle.
 * Tek örnek createChatSpeak() ile kurulur; chat route'ları ve arka plan sohbet aynı örneği paylaşır.
 */
export type ChatSpeakPresence = "idle" | "listen" | "voice";

export type ChatSpeakDeps = {
  setPresence: (mode: ChatSpeakPresence) => void;
  sayOut: (text: string) => void;
};

export type ChatSpeak = {
  start: (sessionId: string) => void;
  end: (sessionId: string) => void;
  event: (sessionId: string, ev: string, data: unknown) => void;
};

export function createChatSpeak(deps: ChatSpeakDeps): ChatSpeak {
  const { setPresence, sayOut } = deps;
  const bufs = new Map<string, string>();

  function start(sessionId: string) {
    bufs.set(sessionId, "");
    setPresence("voice");
  }
  function end(sessionId: string) {
    bufs.delete(sessionId);
    if (bufs.size === 0) setPresence("idle");
  }
  function event(sessionId: string, ev: string, data: unknown) {
    const buf = bufs.get(sessionId);
    if (buf === undefined) return;
    const d = (data ?? {}) as { text?: string; message?: string };
    if (ev === "token" && typeof d.text === "string") bufs.set(sessionId, buf + d.text);
    else if (ev === "error") {
      end(sessionId);
      sayOut(String(d.message ?? "olmadı abi, bak"));
    } else if (ev === "no_model") {
      end(sessionId);
      sayOut("Model yok");
    } else if (ev === "done") {
      end(sessionId);
      const text = buf.trim();
      if (text) sayOut(text);
    }
  }

  return { start, end, event };
}
