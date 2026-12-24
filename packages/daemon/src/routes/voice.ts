import type { sse } from "../http";
import { DEFAULT_ECHO_GRACE_MS, shouldDropTranscript } from "../echo-guard";
import { getEchoState } from "../tts";
import type { EarEvent, EarSession } from "../voice-ear";
import type {
  earStatus,
  logEarUnavailable,
  prewarmEar,
} from "../voice-ear";
import type { stripWakeWord, transcribe, voiceStatus } from "../voice";
import type { cancelTts } from "../tts";

/**
 * Voice / kulak (ear) route'ları.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 * STT/mikrofon motoru yeniden kurulmaz; mevcut servis fonksiyonları ve EarSession factory enjekte edilir.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type VoiceRouteDeps = {
  voiceStatus: typeof voiceStatus;
  earStatus: typeof earStatus;
  transcribe: typeof transcribe;
  stripWakeWord: typeof stripWakeWord;
  prewarmEar: typeof prewarmEar;
  logEarUnavailable: typeof logEarUnavailable;
  createEarSession: (onEvent: (e: EarEvent) => void, opts: { isTtsSpeaking: () => boolean }) => EarSession;
  /** server.ts'teki tek mutable oturum durumu (shutdown da bunu kullanır). */
  ear: { current: EarSession | null };
  tts: { isSpeaking(): boolean };
  cancelTts: typeof cancelTts;
  setPresence: (mode: "idle" | "listen" | "voice") => void;
  handleVoiceSkill: (text: string) => unknown;
  sayOut: (text: string) => void;
  stopWake: () => void;
  startWake: (onWake: () => void) => void;
  onWake: () => void;
  sse: typeof sse;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerVoiceRoutes(on: OnRoute, deps: VoiceRouteDeps) {
  const {
    voiceStatus,
    earStatus,
    transcribe,
    stripWakeWord,
    prewarmEar,
    logEarUnavailable,
    createEarSession,
    ear,
    tts,
    cancelTts,
    setPresence,
    handleVoiceSkill,
    sayOut,
    stopWake,
    startWake,
    onWake,
    sse,
    json,
    bad,
  } = deps;

  /* ---- Sesli komut (yerel whisper.cpp) ---- */
  on("GET", "/voice/status", () => json({ ...voiceStatus(), ear: earStatus() }));
  on("POST", "/voice/transcribe", async (req) => {
    // Ses gövdesi ham ikili gönderilir (JSON değil); köken guard'ı zaten uygulandı
    const mime = req.headers.get("x-audio-type") ?? "audio/webm";
    const audio = new Uint8Array(await req.arrayBuffer());
    const r = await transcribe(audio, mime);
    if (!r.ok) return json(r, 422);
    const text = stripWakeWord(r.text);
    return json({ ok: true, raw: r.text, text });
  });

  /* ---- Yerel kulak (Earlybird-29M, canlı): mikrofon (parec) → worker → SSE ---- */
  on("GET", "/voice/ear/status", () => json(earStatus()));
  on("POST", "/voice/ear/prewarm", () => json({ ok: prewarmEar() }));
  on("POST", "/voice/ear/stop", () => {
    const e = ear.current;
    if (!e) return json({ ok: true, stopping: false });
    void e.finish().catch(() => {});
    return json({ ok: true, stopping: true });
  });
  on("POST", "/voice/ear/stream", () => {
    if (ear.current?.active) return bad("Zaten dinliyorum — önce bitir", 409);
    const st = earStatus();
    if (!st.ok) {
      logEarUnavailable(st);
      return bad([st.reason, st.hint].filter(Boolean).join(" — "), 503);
    }
    let sess: EarSession | null = null;
    let bargeAt: number | null = null;
    return sse(
      async (emit) => {
        sess = createEarSession(
          (e) => {
          if (e.ev === "barge") {
            // Kullanıcı TTS konuşurken sesli kesiyor: sadece konuşuyorsa durdur.
            console.log("[ear] barge");
            bargeAt = Date.now();
            if (tts.isSpeaking()) cancelTts("barge-in");
          } else if (e.ev === "update") {
            const text = stripWakeWord(e.text);
            console.log(`[ear] update text="${text}"`);
            emit("update", { t: e.t, text, raw: e.text, words: e.words, guess: e.guess });
            if (text.trim()) setPresence("voice");
          } else if (e.ev === "final") {
            const text = stripWakeWord(e.text);
            console.log(`[ear] final text="${text}"`);
            if (text.trim() && process.env.YAREN_ECHO_GUARD !== "0") {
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
                return;
              }
            }
            emit("final", { t: e.t, text, raw: e.text, words: e.words, guess: e.guess });
            setPresence("idle");
            if (text.trim()) void handleVoiceSkill(text);
          } else if (e.ev === "error") {
            emit("error", { message: e.message });
            setPresence("idle");
            sayOut(e.message || "olmadı abi, bak");
          } else {
            emit(e.ev, e);
            if (e.ev === "ready") {
              console.log("[ear] ready");
              setPresence("listen");
            }
          }
          },
          { isTtsSpeaking: () => tts.isSpeaking() },
        );
        ear.current = sess;
        stopWake();
        const r = sess.start();
        if (!r.ok) {
          if (ear.current === sess) ear.current = null;
          startWake(onWake);
          return;
        }
        await sess.done;
        if (ear.current === sess) ear.current = null;
        startWake(onWake);
      },
      {
        onClose: () => {
          // İstemci akış ortasında koptuysa süreçleri hemen öldür; normal bitişte (final) etkisizdir.
          if (sess?.active) sess.cancel();
        },
      },
    );
  });
}
