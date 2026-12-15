import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fakeYdotool } from "./fake-ydotool";
import { post, readSse, startDaemon, type Daemon } from "./helpers";

const ydo = fakeYdotool();
const KEY = "sk-test-GERCEK-anahtar-1234567890abcdef";

/** Sahte OpenAI-uyumlu sunucu (CoArena/OpenRouter yerine). Anahtarı doğrular, gördüğü başlığı kaydeder. */
function fakeOpenAI(port: number) {
  const seen: { path: string; auth: string | null; body: any }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(req) {
      const u = new URL(req.url);
      const auth = req.headers.get("authorization");
      const body = req.method === "POST" ? await req.json() : null;
      seen.push({ path: u.pathname, auth, body });
      if (auth !== `Bearer ${KEY}`) return Response.json({ error: { message: "Invalid API key provided" } }, { status: 401 });
      if (u.pathname === "/api/v1/models") return new Response("not found", { status: 404 }); // bazı sağlayıcılar kapatır
      if (u.pathname !== "/api/v1/chat/completions") return new Response("yok", { status: 404 });
      if (body.model !== "deneme/model-1") return Response.json({ error: { message: `model '${body.model}' not found` } }, { status: 404 });
      if (!body.stream) return Response.json({ choices: [{ message: { content: "pong" } }] });
      const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: "Özel cevap" } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { seen, stop: () => server.stop(true) };
}

const BASE = "http://127.0.0.1:14171/api/v1";
let d: Daemon;
let api: ReturnType<typeof fakeOpenAI>;
beforeAll(async () => {
  api = fakeOpenAI(14171);
  d = await startDaemon({ port: 14202, providerPorts: [14181, 14182, 14183], env: ydo.env });
});
afterAll(async () => {
  await d.stop();
  api.stop();
});

const testWith = async (b: unknown) => (await post(d.base, "/settings/model/test", b)).json();

describe("Bağlantıyı Test Et — bağlanamazsa gerçek hata", () => {
  test("yanlış anahtar → HTTP 401 + sunucunun mesajı; anahtar metinde yok", async () => {
    const r = await testWith({ provider: "custom", custom: { baseUrl: BASE, model: "deneme/model-1" }, apiKey: "sk-yanlis-anahtar-000000" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("HTTP 401");
    expect(r.error).toContain("Invalid API key provided");
    expect(r.error).not.toContain("sk-yanlis-anahtar-000000");
  });

  test("kapalı adres → bağlantı reddedildi", async () => {
    const r = await testWith({ provider: "custom", custom: { baseUrl: "http://127.0.0.1:14199/v1", model: "x" }, apiKey: KEY });
    expect(r.ok).toBe(false);
    expect(r.error.toLowerCase()).toMatch(/reddedildi|refused|unable to connect/);
  });

  test("uzak http reddedilir (anahtar şifresiz gitmesin)", async () => {
    const r = await testWith({ provider: "custom", custom: { baseUrl: "http://api.example.com/v1", model: "x" } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("https");
  });

  test("kapalı yerel sağlayıcı (Ollama) → 'model listesi' aşamasında gerçek hata", async () => {
    const r = await testWith({ provider: "ollama" });
    expect(r.ok).toBe(false);
    expect(r.stage).toBe("model listesi");
  });
});

describe("Özel sağlayıcı: kaydet, kullan, anahtar güvenliği", () => {
  test("Kaydet: anahtar .env'de (600); DB/API yanıtında yok", async () => {
    const res = await post(d.base, "/settings/model", { provider: "custom", custom: { name: "Deneme", baseUrl: BASE, model: "deneme/model-1" }, apiKey: KEY });
    expect(res.status).toBe(200);
    const pub = await res.json();
    expect(JSON.stringify(pub)).not.toContain(KEY);
    expect(pub.custom.hasApiKey).toBe(true);
    expect(pub.custom.apiKeyMask).toBe("sk-••••cdef");
    const envFile = join(d.data, ".env");
    expect(readFileSync(envFile, "utf8")).toContain(KEY);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    for (const f of ["dive.db", "dive.db-wal"]) {
      const p = join(d.data, f);
      if (existsSync(p)) expect(readFileSync(p).includes(Buffer.from(KEY))).toBe(false);
    }
    expect(JSON.stringify(await (await fetch(`${d.base}/settings/model`)).json())).not.toContain(KEY);
  });

  test("Test Et (kayıtlı anahtar): /models kapalı ama sohbet çalışıyor → Bağlandı + not", async () => {
    const r = await testWith({});
    expect(r.ok).toBe(true);
    expect(r.reply).toBe("pong");
    expect(r.note).toContain("Model listesi alınamadı");
  });

  test("Sohbet sadece seçili sağlayıcıya; anahtar Bearer ile; kayıtlara/audit'e sızmaz", async () => {
    const { session } = await (await post(d.base, "/sessions", { title: "özel" })).json();
    const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: `anahtarım ${KEY} bunu yazma` }));
    expect(events.find((e) => e.ev === "meta")?.data.provider).toBe("Deneme");
    expect(events.filter((e) => e.ev === "token").map((e) => e.data.text).join("")).toBe("Özel cevap");
    const chat = api.seen.filter((s) => s.path.endsWith("/chat/completions") && s.body?.stream);
    expect(chat.at(-1)!.auth).toBe(`Bearer ${KEY}`);
    const s = await (await fetch(`${d.base}/sessions/${session.id}`)).json();
    expect(JSON.stringify(s)).not.toContain(KEY);
    expect(readFileSync(join(d.data, "audit.log"), "utf8")).not.toContain(KEY);
  });

  test("Yanlış model adı → sunucunun gerçek hatası, token yok", async () => {
    await post(d.base, "/settings/model", { custom: { model: "olmayan/model" } });
    const { session } = await (await post(d.base, "/sessions", { title: "hata" })).json();
    const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "selam" }));
    expect(events.map((e) => e.ev)).not.toContain("token");
    expect(events.find((e) => e.ev === "error")?.data.message).toContain("model 'olmayan/model' not found");
    await post(d.base, "/settings/model", { custom: { model: "deneme/model-1" } });
  });

  test("Anahtarı sil: '' → .env'den kalkar", async () => {
    const pub = await (await post(d.base, "/settings/model", { apiKey: "" })).json();
    expect(pub.custom.hasApiKey).toBe(false);
    expect(readFileSync(join(d.data, ".env"), "utf8")).not.toContain(KEY);
  });
});
