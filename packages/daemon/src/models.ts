import type { Db } from "./db";
import { activeProvider, getModelConfig, type ActiveProvider } from "./providers";
import { redact } from "./redact";

export type ChatMsg = { role: "system" | "user" | "assistant"; content: string; images?: string[] };

export type StreamEvent =
  | { type: "token"; text: string }
  | { type: "reasoning"; text: string } // modelin düşünme metni: DB'ye/audit'e yazılmaz, sadece UI çekmecesi
  | { type: "usage"; prompt: number; completion: number }
  | { type: "done"; reason: string };

/** Hata metnini kullanıcıya olduğu gibi (ama sırsız) göster. Uydurma açıklama yok. */
export function describeError(e: unknown): string {
  const err = e as Error & { code?: string; cause?: { code?: string } };
  const code = err?.code || err?.cause?.code;
  const msg = err?.message || String(e);
  let hint = "";
  if (code === "ConnectionRefused" || /ECONNREFUSED|Unable to connect|connection refused/i.test(msg)) hint = "bağlantı reddedildi (sunucu kapalı olabilir)";
  else if (err?.name === "TimeoutError" || /timed? ?out/i.test(msg)) hint = "zaman aşımı";
  else if (/certificate|CERT_|TLS|SSL/i.test(msg)) hint = "TLS/sertifika hatası";
  else if (/ENOTFOUND|getaddrinfo|DNS|resolve host/i.test(msg)) hint = "adres çözülemedi (DNS)";
  else if (/redirect/i.test(msg)) hint = "sunucu yönlendirme yaptı (güvenlik için izlenmedi)";
  const raw = redact(msg).slice(0, 300);
  return hint ? `${hint} — ${raw}` : raw;
}

/** HTTP hata gövdesinden anlamlı mesajı çıkar (OpenAI/Ollama biçimleri). */
export async function httpError(r: Response): Promise<string> {
  const text = await r.text().catch(() => "");
  let detail: unknown = text;
  try {
    const j = JSON.parse(text);
    detail = j?.error?.message ?? j?.error ?? j?.message ?? j?.detail ?? text;
  } catch { /* gövde JSON değilse ham metin kullanılır */ }
  const d = typeof detail === "string" ? detail : JSON.stringify(detail);
  return redact(`HTTP ${r.status}${r.statusText ? " " + r.statusText : ""}${d ? ": " + d : ""}`).slice(0, 400);
}

export async function listModels(p: ActiveProvider, timeoutMs = 4000): Promise<string[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  const url = p.kind === "ollama" ? `${p.base}/api/tags` : `${p.base}/models`;
  const r = await p.fetch(url, { signal, headers: p.headers() });
  if (!r.ok) throw new Error(await httpError(r));
  const j = (await r.json()) as { models?: { name: string }[]; data?: { id: string }[] };
  return p.kind === "ollama" ? (j.models ?? []).map((m) => m.name) : (j.data ?? []).map((m) => m.id);
}

export class NoModelError extends Error {
  constructor(public reason: string, public provider: string) {
    super("Model yok");
  }
}

export type Resolved = { provider: ActiveProvider; model: string };

/** SADECE seçili sağlayıcı. Bağlanamazsa NoModelError (gerçek hata metniyle) — başka sağlayıcıya geçilmez. */
export async function resolveModel(db: Db): Promise<Resolved> {
  const cfg = getModelConfig(db);
  const p = activeProvider(cfg);
  if ("error" in p) throw new NoModelError(p.error, cfg.provider);
  if (p.id === "custom") {
    if (!cfg.custom.model) throw new NoModelError("Özel sağlayıcı için model adı girilmedi", p.label);
    return { provider: p, model: cfg.custom.model };
  }
  let models: string[];
  try {
    models = await listModels(p, 2000);
  } catch (e) {
    throw new NoModelError(`Bağlanamadı: ${describeError(e)}`, p.label);
  }
  if (!models.length) throw new NoModelError("Bağlandı ama yüklü model yok", p.label);
  if (cfg.model && !models.includes(cfg.model)) throw new NoModelError(`Seçili model (${cfg.model}) bu sağlayıcıda yok`, p.label);
  return { provider: p, model: cfg.model ?? models[0] };
}

/** Kaba token tahmini (sağlayıcı usage dönmezse). Türkçe için ~3.5 karakter/token. */
export function estimateTokens(text: string) {
  return Math.ceil(text.length / 3.5);
}

export { streamChat } from "./models_stream";
