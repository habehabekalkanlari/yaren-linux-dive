import type { getEchoState, speakTts, tts, ttsStatus } from "./tts";

/**
 * Ada (presence) durumu, seslendirme yardımcıları ve wake döngüsü.
 * Tek örnek createPresenceVoice() ile kurulur; tüm servis ve route'lar aynı örneği paylaşır.
 */
export type PresenceMode = "idle" | "listen" | "voice";

export type PresenceVoiceDeps = {
  broadcast: (ev: string, data: unknown) => void;
  tts: Pick<typeof tts, "isSpeaking" | "isMuted">;
  ttsStatus: typeof ttsStatus;
  speakTts: typeof speakTts;
  getEchoState: typeof getEchoState;
  /** Wake selamlamasından sonra çağrılır (ör. kısa kulak/STT dinleme penceresi aç). */
  afterWake?: () => void;
};

export type PresenceVoice = {
  getPresenceMode: () => PresenceMode;
  setPresence: (mode: PresenceMode) => void;
  sayGuide: (text: string) => void;
  sayOut: (text: string) => void;
  onWake: () => void;
};

export function createPresenceVoice(deps: PresenceVoiceDeps): PresenceVoice {
  const { broadcast, tts, ttsStatus, speakTts, getEchoState } = deps;

  /** Ada (Floating Island) göstergesi için sade durum: idle | listen | voice. */
  let presenceMode: PresenceMode = "idle";
  function setPresence(mode: PresenceMode) {
    if (presenceMode === mode) return;
    presenceMode = mode;
    broadcast("presence", { mode, at: Date.now() });
  }

  /** Guide sesi: TTS kapalı/hazır değilse sessizce geç; hata üretmez. */
  function sayGuide(text: string) {
    if (process.env.YAREN_TTS === "0" || tts.isMuted()) return;
    try {
      if (!ttsStatus().ok) return;
      speakTts(text);
    } catch { /* TTS kapalıysa/başarısızsa guide sessiz kalır */ }
  }

  /** Ses: Piper TTS (eSpeak yok). Testlerde YAREN_TTS=0 otomatik konuşmayı kapatır. */
  function sayOut(text: string) {
    const t = String(text ?? "").trim();
    if (!t || process.env.YAREN_TTS === "0") return;
    try {
      speakTts(t);
    } catch (e) { console.warn(`[tts] seslendirme başarısız: ${(e as Error).message}`); }
  }

  let lastWakeAt = 0;
  function onWake(): void {
    const now = Date.now();
    const echo = getEchoState();
    if (tts.isSpeaking() || now - lastWakeAt < 20000) return;
    if (echo.endedAt && now - echo.endedAt < 3000) return;
    lastWakeAt = now;
    broadcast("wake", { at: now });
    setPresence("listen");
    sayOut("efendim abi");
    deps.afterWake?.();
  }

  return { getPresenceMode: () => presenceMode, setPresence, sayGuide, sayOut, onWake };
}
