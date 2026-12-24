import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { bad, body, json } from "../src/http";
import { registerModelRoutes, type ModelRouteDeps, type OnRoute, type Route } from "../src/routes/models";

const SENTINEL = "sk-test-SENTINEL-12345";

/** server.ts'teki on() ile aynı regex üretimi; yakalanan route'ları sırayla gezmek için. */
function makeRouter(overrides: Partial<ModelRouteDeps> = {}) {
  const routes: [string, RegExp, Route, string][] = [];
  const on: OnRoute = (method, path, h) => {
    routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h, path]);
    return routes.length;
  };
  const db = openDb(join(mkdtempSync(join(tmpdir(), "yaren-models-")), "t.db"));
  const calls: { saved?: any; testedKey?: string | undefined; secrets: (string | undefined)[]; audits: any[]; broadcasts: any[]; selected?: any } = {
    secrets: [],
    audits: [],
    broadcasts: [],
  };
  const deps: ModelRouteDeps = {
    db,
    selectedStatus: async () => ({ id: "ollama", label: "Ollama", up: true, models: ["qwen", "llama3"], error: undefined, remote: false }),
    getModelConfig: (() => ({ provider: "custom", model: null, custom: { name: "Test", baseUrl: "https://api.example.com", model: "m1", allowImages: false } })) as any,
    activeProvider: ((cfg: any) => ({ id: cfg.provider, label: cfg.provider, kind: "openai", base: "http://127.0.0.1:1", remote: false, allowImages: false })) as any,
    listModels: (async () => ["qwen"]) as any,
    describeError: ((e: any) => String(e?.message ?? e)) as any,
    mergeConfig: ((cur: any) => ({ ok: true, config: cur })) as any,
    saveModelConfig: ((_db: any, b: any) => {
      calls.saved = b;
      return { ok: true, config: { provider: b.provider, model: b.model, custom: b.custom ?? {} } };
    }) as any,
    publicConfig: ((_db: any) => ({
      provider: "custom",
      model: "m1",
      custom: { name: "Test", baseUrl: "https://api.example.com", model: "m1", allowImages: false, hasApiKey: true, apiKeyMask: "sk-…2345", remote: true },
      providers: [],
      envPath: "/tmp/.env",
    })) as any,
    testConnection: (async () => ({ ok: true, provider: "custom", address: "https://api.example.com", stage: "baglanti", ms: 12 })) as any,
    registerSecret: ((s: string | undefined) => void calls.secrets.push(s)) as any,
    audit: ((e: any) => void calls.audits.push(e)) as any,
    broadcast: (ev: string, d: unknown) => void calls.broadcasts.push({ ev, d }),
    json,
    bad,
    body,
    ...overrides,
  };
  registerModelRoutes(on, deps);

  async function call(method: string, path: string, payload?: unknown) {
    const url = new URL("http://127.0.0.1:4096" + path);
    const req = new Request(url, {
      method,
      headers: payload !== undefined ? { "content-type": "application/json" } : undefined,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    for (const [m, re, h] of routes) {
      if (m !== method) continue;
      const match = url.pathname.match(re);
      if (!match) continue;
      return h(req, url, match.slice(1).map(decodeURIComponent));
    }
    return new Response("bulunamadı", { status: 404 });
  }
  return { routes, call, calls };
}

describe("models route modülü — kayıt ve akış regresyonu", () => {
  test("5 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes } = makeRouter();
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "GET /models",
      "GET /models/all",
      "GET /settings/model",
      "POST /settings/model",
      "POST /settings/model/test",
    ]);
  });

  test("GET /models ve /models/all seçili sağlayıcı özetini döner", async () => {
    const { call } = makeRouter();
    const m = await (await call("GET", "/models")).json();
    expect(m.selected.id).toBe("ollama");
    expect(m.models).toEqual([
      { id: "qwen", provider: "Ollama", name: "qwen" },
      { id: "llama3", provider: "Ollama", name: "llama3" },
    ]);
    expect(m.active).toBe("qwen");
    expect(m.empty).toBe(false);

    const all = await (await call("GET", "/models/all")).json();
    expect(all.providers.map((p: any) => p.id)).toEqual(["ollama", "lmstudio", "llama", "custom"]);
    expect(all.providers.at(-1)).toMatchObject({ id: "custom", label: "Test", up: true, models: ["m1"], remote: true });
  });

  test("POST /settings/model: anahtar kaydetme fonksiyonuna gider; cevap, audit ve broadcast'e SIZMAZ", async () => {
    const { call, calls } = makeRouter();
    const res = await call("POST", "/settings/model", {
      provider: "custom",
      model: "m1",
      custom: { name: "Test", baseUrl: "https://api.example.com", model: "m1" },
      apiKey: SENTINEL,
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SENTINEL);
    expect(text).toContain("sk-…2345"); // maske görünür, anahtar değil

    // anahtar saveModelConfig'e iletildi (davranış korunur)
    expect(calls.saved.apiKey).toBe(SENTINEL);
    // audit yalnızca var/yok bilgisini içerir
    expect(calls.audits.length).toBe(1);
    expect(calls.audits[0].result).toContain("anahtar: var");
    expect(JSON.stringify(calls.audits)).not.toContain(SENTINEL);
    expect(JSON.stringify(calls.broadcasts)).not.toContain(SENTINEL);
    expect(calls.broadcasts).toEqual([{ ev: "model_config", d: { provider: "custom" } }]);
  });

  test("POST /settings/model: kaydetme hatası 400 döner", async () => {
    const { call } = makeRouter({
      saveModelConfig: (() => ({ ok: false, error: "Geçersiz sağlayıcı" })) as any,
    });
    const res = await call("POST", "/settings/model", { provider: "x" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Geçersiz sağlayıcı");
  });

  test("POST /settings/model/test: anahtar registerSecret + testConnection'a gider; cevap/audit'e SIZMAZ", async () => {
    const { call, calls } = makeRouter();
    const res = await call("POST", "/settings/model/test", { provider: "custom", model: "m1", apiKey: ` ${SENTINEL} ` });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SENTINEL);
    // trim edilmiş anahtar iletildi
    expect(calls.secrets).toEqual([SENTINEL]);
    expect(calls.audits.length).toBe(1);
    expect(JSON.stringify(calls.audits)).not.toContain(SENTINEL);
  });

  test("POST /settings/model/test: birleştirme hatası 200 + stage=ayar döner (eski davranış)", async () => {
    const { call, calls } = makeRouter({
      mergeConfig: (() => ({ ok: false, error: "Geçersiz URL" })) as any,
    });
    const res = await call("POST", "/settings/model/test", { provider: "custom", apiKey: SENTINEL });
    expect(res.status).toBe(200);
    const bodyJson = await res.json();
    expect(bodyJson).toMatchObject({ ok: false, provider: "custom", address: "—", stage: "ayar", error: "Geçersiz URL", ms: 0 });
    expect(JSON.stringify(bodyJson)).not.toContain(SENTINEL);
    expect(calls.secrets).toEqual([]); // merge hatasında anahtar işlenmez
  });

  test("GET /settings/model maskeli görünüm döner, anahtar içermez", async () => {
    const { call } = makeRouter();
    const res = await call("GET", "/settings/model");
    const text = await res.text();
    expect(text).toContain("apiKeyMask");
    expect(text).not.toContain(SENTINEL);
    const parsed = JSON.parse(text);
    expect(parsed).toMatchObject({ provider: "custom", custom: { hasApiKey: true } });
    expect(typeof parsed.custom.apiKeyMask).toBe("string");
    expect(parsed.custom.apiKeyMask).not.toBe(SENTINEL);
  });
});
