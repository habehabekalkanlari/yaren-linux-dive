import type { cancelTts, speakTts, ttsStatus } from "../tts";

/**
 * Piper TTS route'ları: GET /tts/status, POST /tts/say, POST /tts/stop.
 * Ses motoru singleton'ı server.ts'te kurulur; burada yalnızca enjekte edilen fonksiyonlar çağrılır.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type TtsRouteDeps = {
  ttsStatus: typeof ttsStatus;
  speakTts: typeof speakTts;
  cancelTts: typeof cancelTts;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerTtsRoutes(on: OnRoute, deps: TtsRouteDeps) {
  const { ttsStatus, speakTts, cancelTts, json, bad, body } = deps;

  on("GET", "/tts/status", () => json(ttsStatus()));
  on("POST", "/tts/say", async (req) => {
    const b = await body(req);
    const text = typeof b.text === "string" ? b.text : "";
    if (!text.trim()) return bad("Metin boş");
    const r = speakTts(text);
    if (!r.ok) return json({ ok: false, error: r.error }, 503);
    return json(r);
  });
  on("POST", "/tts/stop", () => {
    cancelTts("kullanıcı");
    return json({ ok: true });
  });
}
