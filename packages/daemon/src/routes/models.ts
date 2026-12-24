import { CONTEXT_WARN_TOKENS } from "../config";
import type { Db } from "../db";
import type { audit } from "../audit";
import type { testConnection } from "../model_test";
import type { describeError, listModels } from "../models";
import type { activeProvider, getModelConfig, mergeConfig, publicConfig, saveModelConfig } from "../providers";
import type { registerSecret } from "../redact";

/**
 * Model / sağlayıcı ayarları route'ları.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 * API anahtarı yalnızca saveModelConfig/testConnection'a iletilir; cevaba ve audit'e asla yazılmaz.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type SelectedStatus = {
  id: string;
  label: string;
  up: boolean;
  models: string[];
  error?: string;
  remote: boolean;
};

export type ModelRouteDeps = {
  db: Db;
  selectedStatus: () => Promise<SelectedStatus>;
  getModelConfig: typeof getModelConfig;
  activeProvider: typeof activeProvider;
  listModels: typeof listModels;
  describeError: typeof describeError;
  mergeConfig: typeof mergeConfig;
  saveModelConfig: typeof saveModelConfig;
  publicConfig: typeof publicConfig;
  testConnection: typeof testConnection;
  registerSecret: typeof registerSecret;
  audit: typeof audit;
  broadcast: (ev: string, data: unknown) => void;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerModelRoutes(on: OnRoute, deps: ModelRouteDeps) {
  const {
    db,
    selectedStatus,
    getModelConfig,
    activeProvider,
    listModels,
    describeError,
    mergeConfig,
    saveModelConfig,
    publicConfig,
    testConnection,
    registerSecret,
    audit,
    broadcast,
    json,
    bad,
    body,
  } = deps;

  on("GET", "/models", async () => {
    const sel = await selectedStatus();
    const cfg = getModelConfig(db);
    const models = sel.models.map((m) => ({ id: m, provider: sel.label, name: m }));
    const active = sel.id === "custom" ? cfg.custom.model || null : (cfg.model ?? sel.models[0] ?? null);
    return json({ selected: sel, models, active, empty: !sel.up || models.length === 0, contextWarn: CONTEXT_WARN_TOKENS });
  });

  /**
   * Çoklu çalıştırma için seçilebilir modeller: sadece YEREL sağlayıcılar yoklanır (kısa zaman aşımı).
   * Özel sağlayıcı yoklanmaz (dışarı istek yok); kullanıcının kayıtlı model adı + elle yazabileceği alan.
   */
  on("GET", "/models/all", async () => {
    const cfg = getModelConfig(db);
    const local = await Promise.all(
      (["ollama", "lmstudio", "llama"] as const).map(async (id) => {
        const p = activeProvider({ ...cfg, provider: id });
        if ("error" in p) return { id, label: id, up: false, models: [] as string[], error: p.error };
        try {
          return { id, label: p.label, up: true, models: await listModels(p, 1200) };
        } catch (e) {
          return { id, label: p.label, up: false, models: [] as string[], error: describeError(e) };
        }
      }),
    );
    const custom = { id: "custom", label: cfg.custom.name || "Özel", up: !!cfg.custom.baseUrl, models: cfg.custom.model ? [cfg.custom.model] : [], remote: !!cfg.custom.baseUrl && !cfg.custom.baseUrl.includes("127.0.0.1") && !cfg.custom.baseUrl.includes("localhost"), error: cfg.custom.baseUrl ? undefined : "Ayarlar > Model'de tanımlı değil" };
    return json({ providers: [...local, custom] });
  });

  /* ---- Ayarlar > Model ---- */
  on("GET", "/settings/model", () => json(publicConfig(db)));
  on("POST", "/settings/model", async (req) => {
    const b = await body(req);
    const r = saveModelConfig(db, { provider: b.provider, model: b.model, custom: b.custom, apiKey: b.apiKey });
    if (!r.ok) return bad(r.error);
    const pc = publicConfig(db);
    // audit: sağlayıcı değişimi (anahtar ASLA; sadece var/yok)
    audit({ model: null, action: "model_ayari", command: `${pc.provider} ${pc.provider === "custom" ? pc.custom.baseUrl + " " + pc.custom.model : (pc.model ?? "otomatik")}`, result: `kaydedildi (anahtar: ${pc.custom.hasApiKey ? "var" : "yok"})` });
    broadcast("model_config", { provider: pc.provider });
    return json(pc);
  });
  on("POST", "/settings/model/test", async (req) => {
    const b = await body(req);
    // Formdaki (kaydedilmemiş) değerlerle test; anahtar verilmediyse .env'deki kullanılır
    const m = mergeConfig(getModelConfig(db), { provider: b.provider, model: b.model, custom: b.custom });
    if (!m.ok) return json({ ok: false, provider: b.provider ?? "?", address: "—", stage: "ayar", error: m.error, ms: 0 });
    const key = typeof b.apiKey === "string" && b.apiKey.trim() ? b.apiKey.trim() : undefined;
    if (key) registerSecret(key);
    const r = await testConnection(m.config, key);
    audit({ model: null, action: "baglanti_testi", command: `${r.provider} ${r.address}`, result: r.ok ? `bağlandı (${r.ms} ms)` : `bağlanamadı: ${r.error}` });
    return json(r);
  });
}
