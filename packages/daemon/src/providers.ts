import { ENV_PATH, PROVIDERS, localFetch } from "./config";
import type { Db } from "./db";
import { getSetting, setSetting } from "./db";
import { registerSecret } from "./redact";
import { getApiKey, maskKey, setApiKey } from "./secrets";

/**
 * Model sağlayıcı seçimi — kullanıcı ne seçerse SADECE o çalışır, diğerleri kapalı. Fallback yok.
 *   ollama | lmstudio | llama  → sabit yerel adres
 *   custom                     → kullanıcının Base URL + Model; API anahtarı .env'de (secrets.ts)
 */
export type ProviderId = "ollama" | "lmstudio" | "llama" | "custom";
export const PROVIDER_IDS: ProviderId[] = ["ollama", "lmstudio", "llama", "custom"];

export type CustomCfg = { name: string; baseUrl: string; model: string; allowImages: boolean };
export type ModelConfig = { provider: ProviderId; model: string | null; custom: CustomCfg };

export type ActiveProvider = {
  id: ProviderId;
  label: string;
  kind: "ollama" | "openai";
  base: string; // openai türünde /v1 dahil kök
  remote: boolean;
  allowImages: boolean;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  headers: () => Record<string, string>;
};

const DEFAULT: ModelConfig = { provider: "ollama", model: null, custom: { name: "", baseUrl: "", model: "", allowImages: false } };
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

export function getModelConfig(db: Db): ModelConfig {
  const c = getSetting<Partial<ModelConfig>>(db, "model_config", {});
  return {
    provider: PROVIDER_IDS.includes(c.provider as ProviderId) ? (c.provider as ProviderId) : DEFAULT.provider,
    model: typeof c.model === "string" && c.model ? c.model : null,
    custom: { ...DEFAULT.custom, ...(c.custom ?? {}) },
  };
}

/** Base URL doğrulama: http(s), kimlik bilgisi yok; uzak adres https olmak zorunda. */
export function normalizeBaseUrl(raw: string): { ok: true; url: string; remote: boolean } | { ok: false; error: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, error: "Geçersiz URL" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "Sadece http(s) desteklenir" };
  if (u.username || u.password) return { ok: false, error: "URL içine kullanıcı/parola yazma; API Key alanını kullan" };
  if (u.search || u.hash) return { ok: false, error: "URL sorgu (?…) içermemeli" };
  const local = LOCAL_HOSTS.includes(u.hostname);
  if (!local && u.protocol !== "https:") return { ok: false, error: "Uzak adres https olmalı (API anahtarı şifresiz gitmesin)" };
  const url = u.toString().replace(/\/+$/, "").replace(/\/chat\/completions$/, "").replace(/\/+$/, "");
  return { ok: true, url, remote: !local };
}

export type ConfigInput = { provider?: string; model?: string | null; custom?: Partial<CustomCfg>; apiKey?: string | null };

/** Kaydetmeden birleştir (Test Et için de). Anahtar burada uygulanmaz. */
export function mergeConfig(cur: ModelConfig, b: ConfigInput): { ok: true; config: ModelConfig } | { ok: false; error: string } {
  const next: ModelConfig = { ...cur, custom: { ...cur.custom } };
  if (b.provider !== undefined) {
    if (!PROVIDER_IDS.includes(b.provider as ProviderId)) return { ok: false, error: "Geçersiz sağlayıcı" };
    if (b.provider !== cur.provider) next.model = null; // başka sağlayıcının modeli taşınmaz
    next.provider = b.provider as ProviderId;
  }
  if (b.model !== undefined) next.model = b.model ? String(b.model).slice(0, 200) : null;
  const c = b.custom;
  if (c) {
    if (c.name !== undefined) next.custom.name = String(c.name).slice(0, 60);
    if (c.model !== undefined) next.custom.model = String(c.model).trim().slice(0, 200);
    if (c.allowImages !== undefined) next.custom.allowImages = !!c.allowImages;
    if (c.baseUrl !== undefined) {
      if (String(c.baseUrl).trim() === "") next.custom.baseUrl = "";
      else {
        const n = normalizeBaseUrl(String(c.baseUrl));
        if (!n.ok) return n;
        next.custom.baseUrl = n.url;
      }
    }
  }
  if (typeof b.apiKey === "string" && /[\r\n]/.test(b.apiKey)) return { ok: false, error: "API anahtarı tek satır olmalı" };
  return { ok: true, config: next };
}

export function saveModelConfig(db: Db, b: ConfigInput) {
  const m = mergeConfig(getModelConfig(db), b);
  if (!m.ok) return m;
  setApiKey(b.apiKey); // sadece .env'ye
  setSetting(db, "model_config", m.config); // anahtar DB'ye YAZILMAZ
  return m;
}

const isRemote = (url: string) => !!url && !LOCAL_HOSTS.includes(new URL(url).hostname);

/** UI'ya giden görünüm: anahtarın kendisi asla, sadece maskesi. */
export function publicConfig(db: Db) {
  const c = getModelConfig(db);
  const key = getApiKey();
  return {
    provider: c.provider,
    model: c.model,
    custom: { ...c.custom, hasApiKey: !!key, apiKeyMask: maskKey(key), remote: isRemote(c.custom.baseUrl) },
    providers: [
      ...PROVIDERS.map((p) => ({ id: p.id, label: p.label, address: p.base.replace(/^https?:\/\//, "") })),
      { id: "custom", label: "Özel (OpenAI-uyumlu)", address: c.custom.baseUrl || "—" },
    ],
    envPath: ENV_PATH,
  };
}

/** Seçili sağlayıcının erişim nesnesi. Özel sağlayıcıda fetch yalnızca o kökene kilitli. */
export function activeProvider(cfg: ModelConfig, apiKeyOverride?: string): ActiveProvider | { error: string } {
  if (cfg.provider !== "custom") {
    const p = PROVIDERS.find((x) => x.id === cfg.provider)!;
    return {
      id: cfg.provider,
      label: p.label,
      kind: p.kind,
      base: p.kind === "openai" ? `${p.base}/v1` : p.base,
      remote: false,
      allowImages: true,
      fetch: localFetch,
      headers: () => ({}),
    };
  }
  const c = cfg.custom;
  if (!c.baseUrl) return { error: "Özel sağlayıcı için Base URL girilmedi" };
  const n = normalizeBaseUrl(c.baseUrl);
  if (!n.ok) return { error: n.error };
  const origin = new URL(n.url).origin;
  const key = apiKeyOverride !== undefined ? apiKeyOverride : getApiKey();
  registerSecret(key);
  return {
    id: "custom",
    label: c.name.trim() || new URL(n.url).hostname,
    kind: "openai",
    base: n.url,
    remote: n.remote,
    allowImages: !n.remote || c.allowImages,
    fetch: (url, init) => {
      if (new URL(url).origin !== origin) return Promise.reject(new Error(`Engellendi: ${new URL(url).host} seçili sağlayıcı değil`));
      return fetch(url, { ...init, redirect: "error" }); // yönlendirmeyle anahtar başka yere gitmesin
    },
    headers: (): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {}),
  };
}
