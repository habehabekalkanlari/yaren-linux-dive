import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeYdotool, waitPending } from "./fake-ydotool";
import { fakeOllama, makeRepo, post, startDaemon, writeAction, type Daemon } from "./helpers";

const ydo = fakeYdotool();

/** İki farklı yerel sağlayıcı: Ollama (model-a) + LM Studio uyumlu (model-b). Kullanıcı ikisini seçer. */
function fakeLm(port: number, reply: string) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === "/v1/models") return Response.json({ data: [{ id: "model-b" }] });
      const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { stop: () => server.stop(true) };
}

async function waitDone(base: string, id: string) {
  for (let i = 0; i < 100; i++) {
    const m = await (await fetch(`${base}/multirun/${id}`)).json();
    if (m.status !== "running") return m;
    await Bun.sleep(50);
  }
  throw new Error("çoklu çalıştırma bitmedi");
}

describe("Kabul: çoklu çalıştırma — seçilmeyen sonuç dosyaya yazılmaz", () => {
  let d: Daemon;
  let a: ReturnType<typeof fakeOllama>;
  let b: ReturnType<typeof fakeLm>;
  let repo: string;
  let session: any;
  beforeAll(async () => {
    repo = makeRepo({ "x.txt": "orijinal\n" });
    a = fakeOllama(14241, { models: ["model-a"], reply: writeAction("x.txt", "A'nın sürümü\n", "A önerisi") });
    b = fakeLm(14242, writeAction("x.txt", "B'nin sürümü\n", "B önerisi"));
    d = await startDaemon({ port: 14243, providerPorts: [14241, 14242, 14249], env: { ...ydo.env, YAREN_SCHEDULER: "0" } });
    session = (await (await post(d.base, "/sessions", { project: repo, task: "karşılaştır" })).json()).session;
  });
  afterAll(async () => {
    await d.stop();
    a.stop();
    b.stop();
  });

  test("geçersiz seçim reddedilir (aynı model iki kez / tek model)", async () => {
    expect((await post(d.base, "/multirun", { session: session.id, text: "x", runs: [{ provider: "ollama", model: "model-a" }] })).status).toBe(400);
    const same = [{ provider: "ollama", model: "model-a" }, { provider: "ollama", model: "model-a" }];
    expect((await post(d.base, "/multirun", { session: session.id, text: "x", runs: same })).status).toBe(400);
  });

  test("iki model çalışır, iki diff yan yana; hiçbiri dosyaya yazmaz", async () => {
    const runs = [{ provider: "ollama", model: "model-a" }, { provider: "lmstudio", model: "model-b" }];
    const { id } = await (await post(d.base, "/multirun", { session: session.id, text: "x.txt'yi değiştir", runs })).json();
    const m = await waitDone(d.base, id);
    expect(m.status).toBe("done");
    expect(m.runs.map((r: any) => r.status)).toEqual(["done", "done"]);
    expect(m.runs[0].answer).toContain("A önerisi");
    expect(m.runs[1].answer).toContain("B önerisi");
    expect(m.diffs[m.runs[0].key][0].diff).toContain("+A'nın sürümü");
    expect(m.diffs[m.runs[1].key][0].diff).toContain("+B'nin sürümü");
    expect(readFileSync(join(session.worktree, "x.txt"), "utf8")).toBe("orijinal\n");
    // seçimden önce Git Diff'te Kabul Et'e açık öneri yok
    expect((await (await fetch(`${d.base}/sessions/${session.id}/proposals`)).json()).proposals).toHaveLength(0);

    // [Bunu Kullan] → B
    expect((await post(d.base, `/multirun/${id}/choose`, { key: m.runs[1].key })).status).toBe(200);
    expect((await post(d.base, `/multirun/${id}/choose`, { key: m.runs[0].key })).status).toBe(409); // ikinci seçim yok
    const pend = (await (await fetch(`${d.base}/sessions/${session.id}/proposals`)).json()).proposals;
    expect(pend).toHaveLength(1);
    expect(pend[0].diff).toContain("+B'nin sürümü"); // sadece seçilenin önerisi
    expect(readFileSync(join(session.worktree, "x.txt"), "utf8")).toBe("orijinal\n"); // hâlâ Kabul Et bekliyor

    // seçilmeyen (A) önerisi "discarded": kabul edilemez
    const after = await (await fetch(`${d.base}/multirun/${id}`)).json();
    const aProp = after.diffs[m.runs[0].key][0];
    expect(aProp.status).toBe("discarded");
    expect((await post(d.base, `/proposals/${aProp.id}/accept`, {})).status).toBe(409);
    expect(readFileSync(join(session.worktree, "x.txt"), "utf8")).toBe("orijinal\n");

    // Seçilen → Kabul Et + izin → yazılır
    const acc = post(d.base, `/proposals/${pend[0].id}/accept`, {});
    await post(d.base, `/permissions/${await waitPending(d.base)}`, { decision: "allow" });
    expect((await acc).status).toBe(200);
    expect(readFileSync(join(session.worktree, "x.txt"), "utf8")).toBe("B'nin sürümü\n");
    expect(d.audit().some((x) => x.eylem === "coklu_calistirma" && x.sonuc.includes("diğeri atıldı"))).toBe(true);
  });

  test("bir model kapalıysa o taraf gerçek hata gösterir, diğeri çalışır; uydurma yok", async () => {
    const runs = [{ provider: "ollama", model: "model-a" }, { provider: "llama", model: "yok" }];
    const { id } = await (await post(d.base, "/multirun", { session: session.id, text: "tekrar", runs })).json();
    const m = await waitDone(d.base, id);
    expect(m.runs[0].status).toBe("done");
    expect(m.runs[1].status).toBe("error");
    expect(m.runs[1].error).toContain("Bağlanamadı");
    expect(m.runs[1].answer).toBe("");
    expect((await post(d.base, `/multirun/${id}/choose`, { key: m.runs[1].key })).status).toBe(409);
  });
});
