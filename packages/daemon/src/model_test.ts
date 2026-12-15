import { describeError, httpError, listModels } from "./models";
import { activeProvider, type ActiveProvider, type ModelConfig } from "./providers";

export type TestResult =
  | { ok: true; provider: string; address: string; models: string[]; model: string | null; reply: string; ms: number; note?: string }
  | { ok: false; provider: string; address: string; stage: string; error: string; ms: number };

/**
 * Bağlantıyı Test Et: gerçekten bağlanır — model listesi + 1–5 token'lık gerçek sohbet isteği.
 * Başarısızsa sunucunun verdiği hatayı aynen (sırsız) döner. Uydurma yok.
 */
export async function testConnection(cfg: ModelConfig, apiKeyOverride?: string): Promise<TestResult> {
  const t0 = Date.now();
  const p = activeProvider(cfg, apiKeyOverride);
  if ("error" in p) return { ok: false, provider: cfg.provider, address: cfg.custom.baseUrl || "—", stage: "ayar", error: p.error, ms: 0 };
  const fail = (stage: string, error: string) => ({ ok: false as const, provider: p.label, address: p.base, stage, error, ms: Date.now() - t0 });

  let models: string[] = [];
  let listErr: string | null = null;
  try {
    models = await listModels(p, 8000);
  } catch (e) {
    listErr = describeError(e);
  }
  // Yerel sağlayıcıda liste alınamıyorsa sunucu yok demektir.
  if (listErr && p.id !== "custom") return fail("model listesi", listErr);

  const model = p.id === "custom" ? cfg.custom.model || null : (cfg.model ?? models[0] ?? null);
  if (!model) {
    if (listErr) return fail("model listesi", listErr);
    return fail("model", p.id === "custom" ? "Model adı girilmedi" : "Bağlandı ama yüklü model yok");
  }
  if (p.id !== "custom" && !models.includes(model)) return fail("model", `Seçili model (${model}) bu sağlayıcıda yok`);

  try {
    const reply = await pingModel(p, model);
    // Bazı uzak sağlayıcılar /models'i kapatır; sohbet çalışıyorsa bu sadece not.
    const note = listErr ? `Model listesi alınamadı (${listErr}); sohbet isteği çalıştı.` : undefined;
    return { ok: true, provider: p.label, address: p.base, models, model, reply, ms: Date.now() - t0, note };
  } catch (e) {
    return fail("sohbet isteği", describeError(e));
  }
}

async function pingModel(p: ActiveProvider, model: string): Promise<string> {
  const signal = AbortSignal.timeout(20_000);
  const headers = { "content-type": "application/json", ...p.headers() };
  const messages = [{ role: "user", content: "ping" }];
  if (p.kind === "ollama") {
    const body = JSON.stringify({ model, stream: false, messages, options: { num_predict: 1 } });
    const r = await p.fetch(`${p.base}/api/chat`, { method: "POST", signal, headers, body });
    if (!r.ok) throw new Error(await httpError(r));
    const j = (await r.json()) as { message?: { content?: string } };
    return (j.message?.content ?? "").slice(0, 80);
  }
  const body = JSON.stringify({ model, stream: false, max_tokens: 5, messages });
  const r = await p.fetch(`${p.base}/chat/completions`, { method: "POST", signal, headers, body });
  if (!r.ok) throw new Error(await httpError(r));
  const j = (await r.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
  if (!j || !Array.isArray(j.choices)) throw new Error("Yanıt OpenAI biçiminde değil (choices yok) — Base URL doğru mu? (genelde …/v1)");
  return (j.choices[0]?.message?.content ?? "").slice(0, 80);
}
