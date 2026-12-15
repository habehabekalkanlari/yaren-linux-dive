import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { fakeYdotool, waitPending } from "./fake-ydotool";
import { post, readSse, startDaemon, type Daemon } from "./helpers";

const ydo = fakeYdotool();

describe("Kabul: Ollama kapalıyken", () => {
  let d: Daemon;
  beforeAll(async () => {
    d = await startDaemon({ port: 14196, providerPorts: [14111, 14112, 14113], env: ydo.env }); // hiçbiri dinlemiyor
  });
  afterAll(() => d.stop());

  test("/health çökmez ve 'Model yok' der", async () => {
    const h = await (await fetch(`${d.base}/health`)).json();
    expect(h.ok).toBe(true);
    expect(h.model).toBe("Model yok");
    expect(h.providers.every((p: any) => !p.up)).toBe(true);
  });

  test("sohbet uydurma cevap üretmez: no_model olayı, token yok", async () => {
    const { session } = await (await post(d.base, "/sessions", { title: "t" })).json();
    const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "merhaba" }));
    const names = events.map((e) => e.ev);
    expect(names).toContain("no_model");
    expect(names).not.toContain("token");
    expect(events.find((e) => e.ev === "no_model")!.data.message).toBe("Model yok");
    const s = await (await fetch(`${d.base}/sessions/${session.id}`)).json();
    expect(s.messages.some((m: any) => m.role === "assistant")).toBe(false);
    expect((await fetch(`${d.base}/health`)).ok).toBe(true);
  });
});

describe("Kabul: dry-run ve izin kartı", () => {
  let d: Daemon;
  beforeAll(async () => {
    d = await startDaemon({ port: 14197, providerPorts: [14121, 14122, 14123], env: ydo.env });
  });
  afterAll(() => d.stop());

  test("dry-run: click/mouse_move/type fareyi oynatmaz, sadece plan döner", async () => {
    const before = ydo.realInput().length;
    for (const [path, body] of [
      ["/input/click", { x: 100, y: 200 }],
      ["/input/mouse_move", { x: 10, y: 20 }],
      ["/input/type", { text: "selam" }],
    ] as const) {
      const r = await (await post(d.base, path, body)).json();
      expect(r.status).toBe("dry_run");
      expect(r.plan.length).toBeGreaterThan(0);
    }
    expect(ydo.realInput().length).toBe(before);
    expect(d.audit().filter((a) => a.karar === "dry_run").length).toBe(3);
  });

  test("canlı mod onaysız açılamaz", async () => {
    expect((await post(d.base, "/live", { on: true })).status).toBe(403);
    expect((await (await fetch(`${d.base}/health`)).json()).live).toBe(false);
  });

  test("Reddet → click çalışmaz ve audit.log'a düşer", async () => {
    expect((await post(d.base, "/live", { on: true, confirm: "CANLI" })).status).toBe(200);
    const before = ydo.realInput().length;
    const clickP = post(d.base, "/input/click", { x: 5, y: 6, model: "test-model" });
    const id = await waitPending(d.base);
    expect((await post(d.base, `/permissions/${id}`, { decision: "deny" })).status).toBe(200);
    const res = await clickP;
    expect(res.status).toBe(403);
    expect((await res.json()).status).toBe("denied");
    expect(ydo.realInput().length).toBe(before); // fare oynamadı
    const last = d.audit().filter((a) => a.eylem === "click").at(-1);
    expect(last.karar).toBe("deny");
    expect(last.sonuc).toContain("reddedildi");
    expect(last.model).toBe("test-model");
    expect(last.zaman).toBeTruthy();
    expect(last.komut).toContain("ydotool");
  });

  test("İzin ver → click gerçekten ydotool'a gider (GÖRELİ hareket; --absolute yok)", async () => {
    const clickP = post(d.base, "/input/click", { x: 7, y: 8 });
    await post(d.base, `/permissions/${await waitPending(d.base)}`, { decision: "allow" });
    expect((await (await clickP).json()).status).toBe("executed");
    expect(ydo.realInput().some((c) => c.startsWith("click 0xC0"))).toBe(true);
    // (7,8) mantıksal hedef; başlangıç kabulü merkez (1152,648) → göreli toplam delta (-1145,-640)
    const rel = ydo
      .realInput()
      .map((c) => /^mousemove -x (-?\d+) -y (-?\d+)$/.exec(c))
      .filter((m): m is RegExpExecArray => !!m);
    expect(rel).toHaveLength(20);
    expect(rel.reduce((s, m) => s + Number(m[1]), 0)).toBe(7 - 1152);
    expect(rel.reduce((s, m) => s + Number(m[2]), 0)).toBe(8 - 648);
    expect(ydo.calls().some((c) => c.includes("--absolute"))).toBe(false);
    await post(d.base, "/live", { on: false });
  });

  test("Hepsini kabul et modunda bile DENY yolları okunmaz", async () => {
    await post(d.base, "/mode", { mode: "accept_all" });
    const { session } = await (await post(d.base, "/sessions", { title: "deny" })).json();
    await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "bak @~/.ssh/id_rsa @~/.config/x .env" }));
    const s = await (await fetch(`${d.base}/sessions/${session.id}`)).json();
    const denied = s.messages.filter((m: any) => m.role === "step" && m.content.includes("yasak yol"));
    expect(denied.length).toBe(2);
    await post(d.base, "/mode", { mode: "ask" });
  });

  test("kalkan döngüsü: Her sefer sor → Güvenlik Ağı → Hepsini kabul et → …", async () => {
    const seq = [];
    for (let i = 0; i < 3; i++) seq.push((await (await post(d.base, "/mode", { cycle: true })).json()).label);
    expect(seq).toEqual(["Güvenlik Ağı", "Hepsini kabul et", "Her sefer sor"]);
  });

  test("yabancı Origin reddedilir", async () => {
    expect((await fetch(`${d.base}/health`, { headers: { origin: "https://evil.example" } })).status).toBe(403);
  });
});
