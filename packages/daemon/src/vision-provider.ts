/**
 * Vision döngüsünün model sağlayıcısı: Google Gemini (OpenAI-uyumlu uç nokta).
 *
 * Kasıtlı olarak sohbet sağlayıcı sisteminden AYRIDIR (`providers.ts` / `PROVIDER_IDS` dokunulmaz):
 * kullanıcının sohbet için seçtiği sağlayıcı ne olursa olsun vision yolu Google'ı kullanır.
 *
 * Anahtar ASLA koda gömülmez; yalnızca ortamdan okunur: GOOGLE_API_KEY → yoksa GEMINI_API_KEY.
 */
import { registerSecret } from "./redact";

export const GOOGLE_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
export const GOOGLE_MODEL = "gemini-flash-lite-latest";
/** Anahtar bu sırayla aranır; ikisi de yoksa vision döngüsü BAŞLAMAZ. */
export const VISION_KEY_ENVS = ["GOOGLE_API_KEY", "GEMINI_API_KEY"] as const;
/** Model yanıtı için varsayılan üst sınır: büyük kare + görsel düşünme 60 sn'yi aşabiliyor. */
export const DEFAULT_ASK_TIMEOUT_MS = 120_000;

export type VisionEnv = Record<string, string | undefined>;

export type VisionKeyResult = { ok: true; key: string; source: string } | { ok: false; error: string };

/** Ortamdan anahtar çözer. Boş/boşluklu değer geçerli sayılmaz. */
export function visionKey(env: VisionEnv = process.env): VisionKeyResult {
  for (const name of VISION_KEY_ENVS) {
    const v = (env[name] ?? "").trim();
    if (v) return { ok: true, key: v, source: name };
  }
  return {
    ok: false,
    error: `Vision için Google API anahtarı yok. ${VISION_KEY_ENVS.join(" veya ")} ortam değişkenini ayarla.`,
  };
}

export type VisionProvider = {
  base: string;
  model: string;
  /** Yalnızca seçili kökene istek atar; başka adrese giden çağrı reddedilir (anahtar sızmasın). */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  headers: () => Record<string, string>;
};

export type VisionProviderResult = { ok: true; provider: VisionProvider } | { ok: false; error: string };

/**
 * Google vision sağlayıcısı. `env.YAREN_VISION_BASE` yalnız testlerde sahte sunucuya yönlendirmek içindir.
 */
export function visionProvider(env: VisionEnv = process.env): VisionProviderResult {
  const k = visionKey(env);
  if (!k.ok) return k;
  registerSecret(k.key);
  const base = (env.YAREN_VISION_BASE || GOOGLE_BASE).replace(/\/+$/, "");
  let origin: string;
  try {
    origin = new URL(base).origin;
  } catch {
    return { ok: false, error: "Vision adresi geçersiz" };
  }
  const model = (env.YAREN_VISION_MODEL || GOOGLE_MODEL).trim() || GOOGLE_MODEL;
  return {
    ok: true,
    provider: {
      base,
      model,
      fetch: (url, init) => {
        let target: URL;
        try {
          target = new URL(url);
        } catch {
          return Promise.reject(new Error("Engellendi: geçersiz adres"));
        }
        if (target.origin !== origin) return Promise.reject(new Error(`Engellendi: ${target.host} vision sağlayıcısı değil`));
        return fetch(url, { ...init, redirect: "error" }); // yönlendirme anahtarı başka yere taşımasın
      },
      headers: () => ({ authorization: `Bearer ${k.key}` }),
    },
  };
}

/** Model yanıtından metni çıkarır; biçim bozuksa hata fırlatır (uydurma yok). */
function contentOf(json: any): string {
  const c = json?.choices?.[0]?.message?.content;
  if (typeof c === "string" && c.trim()) return c;
  // Bazı uyumlu sunucular içeriği parçalar hâlinde döner.
  if (Array.isArray(c)) {
    const text = c.map((p: any) => (typeof p === "string" ? p : p?.text ?? "")).join("");
    if (text.trim()) return text;
  }
  throw new Error("Vision yanıtı boş ya da beklenmeyen biçimde");
}

/**
 * Tek kare + prompt → modelin ham metni. Zaman aşımı ve iptal sinyali desteklenir.
 * HTTP hatası net mesajla fırlar; boş yanıt `done` sayılmaz.
 */
export async function askVision(
  provider: VisionProvider,
  req: { prompt: string; image: string; mime: string },
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_ASK_TIMEOUT_MS;
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await provider.fetch(`${provider.base}/chat/completions`, {
      method: "POST",
      signal: ac.signal,
      headers: { "content-type": "application/json", ...provider.headers() },
      body: JSON.stringify({
        model: provider.model,
        temperature: 0,
        // Gemini'nin OpenAI-uyumlu katmanı destekler: düşük çaba = daha hızlı ve ucuz adım.
        reasoning_effort: "low",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: req.prompt },
              { type: "image_url", image_url: { url: `data:${req.mime};base64,${req.image}` } },
            ],
          },
        ],
      }),
    });
    if (!r.ok) {
      const detail = (await r.text().catch(() => "")).slice(0, 300);
      throw new Error(`Vision sağlayıcısı hatası ${r.status}${detail ? `: ${detail}` : ""}`);
    }
    return contentOf(await r.json());
  } catch (e) {
    if (ac.signal.aborted && opts.signal?.aborted) throw new Error("Vision isteği iptal edildi");
    if (ac.signal.aborted) throw new Error(`Vision isteği zaman aşımına uğradı (${timeoutMs} ms)`);
    throw e;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}
