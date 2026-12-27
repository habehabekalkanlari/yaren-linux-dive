import { describe, expect, test } from "bun:test";
import {
  DEFAULT_ASK_TIMEOUT_MS,
  GOOGLE_BASE,
  GOOGLE_MODEL,
  VISION_KEY_ENVS,
  askVision,
  visionKey,
  visionProvider,
} from "../src/vision-provider";

/**
 * Vision sağlayıcısı: Google (Gemini) — OpenAI-uyumlu uç nokta.
 * Anahtar ASLA koda gömülmez: yalnızca ortam değişkeninden okunur.
 */

describe("visionKey: anahtar yalnız ortamdan", () => {
  test("GOOGLE_API_KEY öncelikli", () => {
    expect(visionKey({ GOOGLE_API_KEY: "g-key", GEMINI_API_KEY: "gem-key" })).toMatchObject({ ok: true, key: "g-key", source: "GOOGLE_API_KEY" });
  });

  test("GOOGLE_API_KEY yoksa GEMINI_API_KEY'e düşer", () => {
    expect(visionKey({ GEMINI_API_KEY: "gem-key" })).toMatchObject({ ok: true, key: "gem-key", source: "GEMINI_API_KEY" });
  });

  test("ikisi de yoksa net hata (iki değişken adı da geçer)", () => {
    const r = visionKey({});
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("beklenmeyen");
    expect(r.error).toContain("GOOGLE_API_KEY");
    expect(r.error).toContain("GEMINI_API_KEY");
    expect(VISION_KEY_ENVS).toEqual(["GOOGLE_API_KEY", "GEMINI_API_KEY"] as any);
  });

  test("boş/boşluklu anahtar geçerli sayılmaz", () => {
    expect(visionKey({ GOOGLE_API_KEY: "   " }).ok).toBe(false);
  });
});

describe("visionProvider: sabitler ve köken kilidi", () => {
  test("varsayılan adres ve model Google'a sabit", () => {
    const r = visionProvider({ GOOGLE_API_KEY: "k" });
    if (!r.ok) throw new Error(r.error);
    expect(r.provider.base).toBe(GOOGLE_BASE);
    expect(r.provider.model).toBe(GOOGLE_MODEL);
    expect(GOOGLE_BASE).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
    expect(GOOGLE_MODEL).toBe("gemini-flash-lite-latest");
    expect(r.provider.headers().authorization).toBe("Bearer k");
  });

  test("anahtar yoksa sağlayıcı da yok (döngü başlamaz)", () => {
    const r = visionProvider({});
    expect(r.ok).toBe(false);
  });

  test("başka kökene istek atılamaz (anahtar sızmaz)", async () => {
    const r = visionProvider({ GOOGLE_API_KEY: "k" });
    if (!r.ok) throw new Error(r.error);
    await expect(r.provider.fetch("https://example.com/v1/chat/completions")).rejects.toThrow(/Engellendi/);
  });
});

/* ------------------------------ sahte Google sunucusu ------------------------------ */

function fakeGoogle(handler: (req: Request, body: any) => Response | Promise<Response>) {
  const seen: { url: string; headers: Record<string, string>; body: any }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const b = await req.json().catch(() => ({}));
      seen.push({ url: req.url, headers: Object.fromEntries(req.headers), body: b });
      return handler(req, b);
    },
  });
  return { server, seen, base: `http://127.0.0.1:${server.port}/v1beta/openai` };
}

const jsonRes = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

describe("askVision: OpenAI-uyumlu chat completions", () => {
  test("prompt + görüntü gönderir, modelin metnini döner", async () => {
    const f = fakeGoogle(() => jsonRes({ choices: [{ message: { content: '{"action":"done"}' } }] }));
    try {
      const r = visionProvider({ GOOGLE_API_KEY: "test-key", YAREN_VISION_BASE: f.base });
      if (!r.ok) throw new Error(r.error);
      const out = await askVision(r.provider, { prompt: "hedef", image: "QUJD", mime: "image/png" });
      expect(out).toBe('{"action":"done"}');
      expect(f.seen).toHaveLength(1);
      const sent = f.seen[0];
      expect(sent.url).toBe(`${f.base}/chat/completions`);
      expect(sent.headers.authorization).toBe("Bearer test-key");
      expect(sent.body.model).toBe(GOOGLE_MODEL);
      const content = sent.body.messages[0].content;
      expect(content[0]).toMatchObject({ type: "text", text: "hedef" });
      expect(content[1].image_url.url).toBe("data:image/png;base64,QUJD");
      // Gemini OpenAI-uyumlu katmanı reasoning_effort kabul eder: düşük tutulur (hız + maliyet).
      expect(sent.body.reasoning_effort).toBe("low");
    } finally {
      f.server.stop(true);
    }
  });

  test("varsayılan zaman aşımı 120 sn", () => {
    expect(DEFAULT_ASK_TIMEOUT_MS).toBe(120_000);
  });

  test("verilen zaman aşımı uygulanır (yavaş yanıt iptal edilir)", async () => {
    const f = fakeGoogle(async () => {
      await Bun.sleep(300);
      return jsonRes({ choices: [{ message: { content: '{"action":"done"}' } }] });
    });
    try {
      const r = visionProvider({ GOOGLE_API_KEY: "k", YAREN_VISION_BASE: f.base });
      if (!r.ok) throw new Error(r.error);
      await expect(askVision(r.provider, { prompt: "p", image: "QQ==", mime: "image/png" }, { timeoutMs: 50 })).rejects.toThrow(/zaman aşımı/);
    } finally {
      f.server.stop(true);
    }
  });

  test("HTTP hatası net mesajla fırlar (sessiz boş yanıt yok)", async () => {
    const f = fakeGoogle(() => jsonRes({ error: "kotan doldu" }, 429));
    try {
      const r = visionProvider({ GOOGLE_API_KEY: "k", YAREN_VISION_BASE: f.base });
      if (!r.ok) throw new Error(r.error);
      await expect(askVision(r.provider, { prompt: "p", image: "QQ==", mime: "image/png" })).rejects.toThrow(/429/);
    } finally {
      f.server.stop(true);
    }
  });

  test("boş içerik uydurulmaz: hata", async () => {
    const f = fakeGoogle(() => jsonRes({ choices: [] }));
    try {
      const r = visionProvider({ GOOGLE_API_KEY: "k", YAREN_VISION_BASE: f.base });
      if (!r.ok) throw new Error(r.error);
      await expect(askVision(r.provider, { prompt: "p", image: "QQ==", mime: "image/png" })).rejects.toThrow(/boş|biçim/);
    } finally {
      f.server.stop(true);
    }
  });
});
