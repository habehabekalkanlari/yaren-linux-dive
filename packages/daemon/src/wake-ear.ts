import { DEFAULT_ECHO_GRACE_MS, shouldDropTranscript } from "./echo-guard";
import type { TtsEchoState } from "./tts";
import type { EarEvent, EarSession, EarStatus } from "./voice-ear";

/**
 * Wake sonrası yerel kulak (EarSession) → sohbet akışı → sesli cevap → wake dönüşü.
 * Tek örnek createWakeEar() ile kurulur; presenceVoice.onWake() selamlamadan sonra trigger() çağırır.
 */
const DEFAULT_LISTEN_MS = 8000;
const DEFAULT_TTS_WAIT_MAX_MS = 4000;
const DEFAULT_REPLY_TTS_WAIT_MAX_MS = 15000;
const DEFAULT_TTS_POLL_MS = 50;

export type WakeEarDeps = {
  earStatus: () => EarStatus;
  logEarUnavailable: (st: EarStatus) => void;
  createEarSession: (onEvent: (e: EarEvent) => void, opts: { isTtsSpeaking: () => boolean }) => EarSession;
  ear: { current: EarSession | null };
  stripWakeWord: (text: string) => string;
  tts: { isSpeaking(): boolean };
  cancelTts: (reason?: string) => void;
  getEchoState: () => TtsEchoState;
  setPresence: (mode: "idle" | "listen" | "voice") => void;
  sessions: { create(opts: { title?: string }): Promise<{ id: string }> };
  runInBackground: (sessionId: string, text: string, origin: "voice" | "schedule") => Promise<void>;
  stopWake: () => void;
  startWake: (onWake: () => void) => void;
  onWake: () => void;
  listenMs?: number;
  ttsWaitMaxMs?: number;
  replyTtsWaitMaxMs?: number;
  ttsPollMs?: number;
};

export type WakeEar = {
  trigger: () => Promise<void>;
  stop: () => void;
};

function oneLine(text: string): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

function resolveListenMs(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) return override;
  const fromEnv = Number(process.env.YAREN_WAKE_LISTEN_MS);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_LISTEN_MS;
}

export function createWakeEar(deps: WakeEarDeps): WakeEar {
  const {
    earStatus,
    logEarUnavailable,
    createEarSession,
    ear,
    stripWakeWord,
    tts,
    cancelTts,
    getEchoState,
    setPresence,
    sessions,
    runInBackground,
    stopWake,
    startWake,
    onWake,
  } = deps;

  const listenMs = resolveListenMs(deps.listenMs);
  const ttsWaitMaxMs = deps.ttsWaitMaxMs ?? DEFAULT_TTS_WAIT_MAX_MS;
  const replyTtsWaitMaxMs = deps.replyTtsWaitMaxMs ?? DEFAULT_REPLY_TTS_WAIT_MAX_MS;
  const ttsPollMs = deps.ttsPollMs ?? DEFAULT_TTS_POLL_MS;

  let busy = false;
  let disposed = false;
  let activeSess: EarSession | null = null;
  let listenTimer: ReturnType<typeof setTimeout> | null = null;

  function clearListenTimer() {
    if (listenTimer) {
      clearTimeout(listenTimer);
      listenTimer = null;
    }
  }

  async function waitForTtsEnd(maxMs: number): Promise<void> {
    if (maxMs <= 0) return;
    const deadline = Date.now() + maxMs;
    while (!disposed && tts.isSpeaking() && Date.now() < deadline) {
      await Bun.sleep(ttsPollMs);
    }
  }

  async function trigger(): Promise<void> {
    if (disposed || busy || ear.current?.active) return;
    busy = true;
    stopWake();
    let sess: EarSession | null = null;
    let finalText = "";
    let bargeAt: number | null = null;
    try {
      await waitForTtsEnd(ttsWaitMaxMs);
      if (disposed) return;

      const st = earStatus();
      if (!st.ok) {
        logEarUnavailable(st);
        return;
      }

      sess = createEarSession(
        (e) => {
          if (e.ev === "barge") {
            bargeAt = Date.now();
            if (tts.isSpeaking()) cancelTts("barge-in");
          } else if (e.ev === "ready") {
            console.log("[ear] dinliyor");
            setPresence("listen");
            clearListenTimer();
            listenTimer = setTimeout(() => {
              if (sess?.active) void sess.finish().catch(() => {});
            }, listenMs);
            (listenTimer as unknown as { unref?: () => void }).unref?.();
          } else if (e.ev === "update") {
            if (oneLine(stripWakeWord(e.text))) setPresence("voice");
          } else if (e.ev === "final") {
            clearListenTimer();
            const text = oneLine(stripWakeWord(e.text));
            if (text && process.env.YAREN_ECHO_GUARD !== "0") {
              const state = getEchoState();
              const rawGrace = Number(process.env.YAREN_ECHO_GRACE_MS);
              const graceMs = Number.isFinite(rawGrace) && rawGrace >= 0 ? rawGrace : DEFAULT_ECHO_GRACE_MS;
              const verdict = shouldDropTranscript(
                {
                  now: Date.now(),
                  transcript: text,
                  ttsSpeaking: state.speaking,
                  ttsStartedAt: state.startedAt,
                  ttsEndedAt: state.endedAt,
                  bargeAt,
                  lastTtsText: state.lastText,
                },
                graceMs,
              );
              if (verdict.drop) {
                console.log(`[echo-guard] drop reason=${verdict.reason} text=${text}`);
                setPresence("idle");
                return;
              }
            }
            console.log(`[ear] metin="${text}"`);
            finalText = text;
            setPresence("idle");
          } else if (e.ev === "error") {
            clearListenTimer();
            setPresence("idle");
            console.log(`[ear] hata ${oneLine(e.message)}`);
          }
        },
        { isTtsSpeaking: () => tts.isSpeaking() },
      );

      activeSess = sess;
      ear.current = sess;
      const r = sess.start();
      if (!r.ok) {
        console.log(`[ear] hata ${oneLine(r.error)}`);
        return;
      }

      await sess.done;
      clearListenTimer();
      if (ear.current === sess) ear.current = null;
      if (activeSess === sess) activeSess = null;
      if (disposed || !finalText) return;

      const s = await sessions.create({ title: `🎙 ${finalText}`.slice(0, 80) });
      await runInBackground(s.id, finalText, "voice");
      console.log("[ear] cevap");
      await waitForTtsEnd(replyTtsWaitMaxMs);
    } catch (err) {
      console.log(`[ear] hata ${oneLine((err as Error)?.message ?? String(err))}`);
    } finally {
      clearListenTimer();
      if (sess && ear.current === sess) ear.current = null;
      if (sess && activeSess === sess) activeSess = null;
      busy = false;
      if (!disposed) startWake(onWake);
    }
  }

  function stop(): void {
    disposed = true;
    clearListenTimer();
    const s = activeSess;
    activeSess = null;
    if (s?.active) s.cancel();
  }

  return { trigger, stop };
}
