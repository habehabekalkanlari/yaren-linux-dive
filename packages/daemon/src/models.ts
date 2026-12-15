import { PROVIDERS, localFetch, type Provider } from "./config";

export type ChatMsg = { role: "system" | "user" | "assistant"; content: string; images?: string[] };
export type ProviderStatus = { id: string; label: string; base: string; up: boolean; models: string[]; error?: string };

/** Her sağlayıcıyı kısa zaman aşımıyla yoklar. Kapalı olan "up: false" döner; asla çökmez. */
export async function probeProviders(timeoutMs = 1200): Promise<ProviderStatus[]> {
  return Promise.all(
    PROVIDERS.map(async (p) => {
      try {
        const models = await listModels(p, timeoutMs);
        return { id: p.id, label: p.label, base: p.base, up: true, models };
      } catch (e) {
        return { id: p.id, label: p.label, base: p.base, up: false, models: [], error: shortErr(e) };
      }
    }),
  );
}

function shortErr(e: unknown) {
  const m = (e as Error)?.message || String(e);
  if (/ECONNREFUSED|Unable to connect|connection refused|ConnectionRefused/i.test(m)) return "kapalı";
  if (/timed? ?out|abort/i.test(m)) return "zaman aşımı";
  return m.slice(0, 120);
}

async function listModels(p: Provider, timeoutMs: number): Promise<string[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  if (p.kind === "ollama") {
    const r = await localFetch(`${p.base}/api/tags`, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = (await r.json()) as { models?: { name: string }[] };
    return (j.models ?? []).map((m) => m.name);
  }
  const r = await localFetch(`${p.base}/v1/models`, { signal });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = (await r.json()) as { data?: { id: string }[] };
  return (j.data ?? []).map((m) => m.id);
}

export class NoModelError extends Error {
  constructor(public tried: string[]) {
    super("Model yok");
  }
}

/**
 * Fallback zinciri: Ollama → LM Studio → llama-server. İstenen "provider/model" varsa önce o denenir.
 * Hiçbiri yoksa NoModelError — UI "Model yok" der, cevap UYDURULMAZ.
 */
export async function resolveModel(preferred?: string | null): Promise<{ provider: Provider; model: string; tried: string[] }> {
  const statuses = await probeProviders();
  const tried: string[] = [];
  if (preferred && preferred.includes("/")) {
    const [pid, ...rest] = preferred.split("/");
    const model = rest.join("/");
    const st = statuses.find((s) => s.id === pid);
    const prov = PROVIDERS.find((p) => p.id === pid);
    if (st?.up && prov && st.models.includes(model)) return { provider: prov, model, tried };
    tried.push(`${pid}/${model}: ${st?.up ? "model yüklü değil" : st?.error ?? "yok"}`);
  }
  for (const st of statuses) {
    const prov = PROVIDERS.find((p) => p.id === st.id)!;
    if (!st.up) {
      tried.push(`${st.label}: ${st.error}`);
      continue;
    }
    if (st.models.length === 0) {
      tried.push(`${st.label}: açık ama model yüklü değil`);
      continue;
    }
    return { provider: prov, model: st.models[0], tried };
  }
  throw new NoModelError(tried);
}

export type StreamEvent =
  | { type: "token"; text: string }
  | { type: "usage"; prompt: number; completion: number }
  | { type: "done"; reason: string };

/** Kaba token tahmini (sağlayıcı usage dönmezse). Türkçe için ~3.5 karakter/token. */
export function estimateTokens(text: string) {
  return Math.ceil(text.length / 3.5);
}

export { streamChat } from "./models_stream";
