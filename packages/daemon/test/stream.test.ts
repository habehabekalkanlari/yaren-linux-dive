import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { fakeYdotool } from "./fake-ydotool";
import { fakeOllama, post, readSse, startDaemon, type Daemon } from "./helpers";

const ydo = fakeYdotool();

describe("Kabul: Durdur → streaming kesilir", () => {
  let d: Daemon;
  let fake: ReturnType<typeof fakeOllama>;
  beforeAll(async () => {
    fake = fakeOllama(14131, { reply: "kelime", delayMs: 40, tokens: 500 }); // ~20 sn akar
    d = await startDaemon({ port: 14198, providerPorts: [14131, 14132, 14133], env: ydo.env });
  });
  afterAll(async () => {
    await d.stop();
    fake.stop();
  });

  test("/chat/stop akışı keser, sağlayıcı bağlantısı iptal edilir", async () => {
    const { session } = await (await post(d.base, "/sessions", { title: "dur" })).json();
    let tokens = 0;
    const t0 = Date.now();
    const r = await post(d.base, "/chat/stream", { session: session.id, text: "uzun yaz" });
    const events = await readSse(r, (ev) => {
      if (ev === "token" && ++tokens === 5) post(d.base, "/chat/stop", { session: session.id });
    });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(tokens).toBeLessThan(40);
    expect(events.find((e) => e.ev === "done")?.data.reason).toBe("aborted");
    await Bun.sleep(150);
    expect(fake.aborted).toBeGreaterThanOrEqual(1);
    const s = await (await fetch(`${d.base}/sessions/${session.id}`)).json();
    expect(s.running).toBe(false);
    expect(s.messages.find((m: any) => m.role === "assistant")?.meta.stopped).toBe(true);
  });

  test("istemci bağlantıyı keserse (AbortController) model akışı da durur", async () => {
    const { session } = await (await post(d.base, "/sessions", { title: "abort" })).json();
    const ctrl = new AbortController();
    const before = fake.aborted;
    const r = await post(d.base, "/chat/stream", { session: session.id, text: "uzun" }, { signal: ctrl.signal });
    let n = 0;
    await readSse(r, (ev) => {
      if (ev === "token" && ++n === 3) ctrl.abort();
    }).catch(() => {});
    await Bun.sleep(400);
    expect(fake.aborted).toBeGreaterThan(before);
    expect((await (await fetch(`${d.base}/sessions/${session.id}`)).json()).running).toBe(false);
  });

  test("seçili sağlayıcı dışına geçilmez: Ollama seçili+kapalı, LM Studio açık → 'Model yok' + gerçek hata", async () => {
    let lmHits = 0;
    const lm = Bun.serve({
      hostname: "127.0.0.1",
      port: 14162,
      fetch(req) {
        lmHits++;
        const u = new URL(req.url);
        if (u.pathname === "/v1/models") return Response.json({ data: [{ id: "qwen-lm" }] });
        const body = `data: ${JSON.stringify({ choices: [{ delta: { content: "LM cevabı" } }] })}\n\ndata: [DONE]\n\n`;
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
    });
    const d2 = await startDaemon({ port: 14201, providerPorts: [14161, 14162, 14163], env: ydo.env });
    try {
      const { session } = await (await post(d2.base, "/sessions", { title: "tek" })).json();
      // varsayılan seçim Ollama (14161, kapalı)
      let events = await readSse(await post(d2.base, "/chat/stream", { session: session.id, text: "selam" }));
      expect(events.map((e) => e.ev)).toContain("no_model");
      expect(events.map((e) => e.ev)).not.toContain("token");
      expect(events.find((e) => e.ev === "no_model")!.data.tried[0]).toContain("Bağlanamadı");
      expect(lmHits).toBe(0); // diğer sağlayıcıya hiç istek gitmedi

      // kullanıcı LM Studio'yu seçer → artık sadece o çalışır
      expect((await post(d2.base, "/settings/model", { provider: "lmstudio" })).status).toBe(200);
      events = await readSse(await post(d2.base, "/chat/stream", { session: session.id, text: "selam" }));
      expect(events.find((e) => e.ev === "meta")?.data.provider).toBe("LM Studio");
      expect(events.filter((e) => e.ev === "token").map((e) => e.data.text).join("")).toBe("LM cevabı");
    } finally {
      await d2.stop();
      lm.stop(true);
    }
  });

  test("model eylem önerirse dry-run'da plan gösterilir, fare oynamaz", async () => {
    const f2 = fakeOllama(14141, { reply: 'Tıklıyorum.\n```action\n{"action":"click","x":50,"y":60,"target":"Kaydet"}\n```' });
    const d2 = await startDaemon({ port: 14199, providerPorts: [14141, 14142, 14143], env: ydo.env });
    try {
      const before = ydo.realInput().length;
      const { session } = await (await post(d2.base, "/sessions", { title: "plan" })).json();
      const events = await readSse(await post(d2.base, "/chat/stream", { session: session.id, text: "kaydet" }));
      const steps = events.filter((e) => e.ev === "step").map((e) => e.data.text);
      expect(steps.some((t) => t.startsWith("Hedef bulundu: Kaydet"))).toBe(true);
      expect(steps.some((t) => t.startsWith("Dry-run planı"))).toBe(true);
      expect(events.find((e) => e.ev === "action")?.data.result.status).toBe("dry_run");
      expect(ydo.realInput().length).toBe(before);
    } finally {
      await d2.stop();
      f2.stop();
    }
  });
});
