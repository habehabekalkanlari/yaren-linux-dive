import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeYdotool, waitPending } from "./fake-ydotool";
import { fakeOllama, makeRepo, post, readSse, startDaemon, writeAction, type Daemon } from "./helpers";

const ydo = fakeYdotool();
const ORIGINAL = "satır bir\nsatır iki\n";

describe("Kabul: Git Diff — Kabul Et / Reddet", () => {
  let d: Daemon;
  let fake: ReturnType<typeof fakeOllama>;
  let repo: string;
  let session: any;
  beforeAll(async () => {
    repo = makeRepo({ "a.txt": ORIGINAL, "b.txt": "b eski\n" });
    let n = 0;
    fake = fakeOllama(14211, { reply: () => (++n % 2 ? writeAction("a.txt", "satır bir\nsatır İKİ\n") : writeAction("b.txt", "b yeni\n")) });
    d = await startDaemon({ port: 14212, providerPorts: [14211, 14218, 14219], env: { ...ydo.env, YAREN_SCHEDULER: "0" } });
    session = (await (await post(d.base, "/sessions", { project: repo, task: "diff deneme" })).json()).session;
  });
  afterAll(async () => {
    await d.stop();
    fake.stop();
  });

  test("model file_write önerir → dosyaya DOKUNULMAZ, öneri bekler", async () => {
    const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "a.txt'yi düzelt" }));
    expect(events.find((e) => e.ev === "action")?.data.result.status).toBe("proposed");
    expect(readFileSync(join(session.worktree, "a.txt"), "utf8")).toBe(ORIGINAL); // yazılmadı
    const { proposals } = await (await fetch(`${d.base}/sessions/${session.id}/proposals`)).json();
    expect(proposals).toHaveLength(1);
    expect(proposals[0].path).toBe("a.txt");
    expect(proposals[0].diff).toContain("+satır İKİ");
    expect(proposals[0].diff).toContain("-satır iki");
  });

  test("Reddet → dosya değişmez, audit.log'a 'reddedildi' düşer", async () => {
    const { proposals } = await (await fetch(`${d.base}/sessions/${session.id}/proposals`)).json();
    const r = await post(d.base, `/proposals/${proposals[0].id}/reject`, {});
    expect(r.status).toBe(200);
    expect(readFileSync(join(session.worktree, "a.txt"), "utf8")).toBe(ORIGINAL);
    const last = d.audit().filter((a) => a.eylem === "file_write").at(-1);
    expect(last.sonuc).toContain("reddedildi");
    expect(last.komut).toBe("a.txt");
    // ikinci kez karar verilemez
    expect((await post(d.base, `/proposals/${proposals[0].id}/accept`, {})).status).toBe(409);
  });

  test("Kabul Et → izin kartı İzin ver → dosya değişir, audit'e düşer", async () => {
    await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "b.txt'yi güncelle" }));
    const { proposals } = await (await fetch(`${d.base}/sessions/${session.id}/proposals`)).json();
    expect(proposals[0].path).toBe("b.txt");
    const acc = post(d.base, `/proposals/${proposals[0].id}/accept`, {});
    await post(d.base, `/permissions/${await waitPending(d.base)}`, { decision: "allow" });
    expect((await acc).status).toBe(200);
    expect(readFileSync(join(session.worktree, "b.txt"), "utf8")).toBe("b yeni\n");
    expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("b eski\n"); // ana repo kirlenmez
    const last = d.audit().filter((a) => a.eylem === "file_write").at(-1);
    expect(last.sonuc).toContain("kabul edildi");
    const st = await (await fetch(`${d.base}/git/status?session=${session.id}`)).json();
    expect(st.diff).toContain("+b yeni");
  });

  test("Kabul Et ama izin kartında Reddet → dosya değişmez", async () => {
    await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "a.txt'yi tekrar düzelt" }));
    const { proposals } = await (await fetch(`${d.base}/sessions/${session.id}/proposals`)).json();
    const acc = post(d.base, `/proposals/${proposals[0].id}/accept`, {});
    await post(d.base, `/permissions/${await waitPending(d.base)}`, { decision: "deny" });
    expect((await acc).status).toBe(403);
    expect(readFileSync(join(session.worktree, "a.txt"), "utf8")).toBe(ORIGINAL);
    expect(d.audit().filter((a) => a.eylem === "file_write").at(-1).sonuc).toContain("yazılmadı");
  });

  test("dosya öneriden sonra değiştiyse Kabul Et yazmaz (sessiz ezme yok)", async () => {
    const { proposals } = await (await fetch(`${d.base}/sessions/${session.id}/proposals`)).json();
    writeFileSync(join(session.worktree, "a.txt"), "kullanıcı elle değiştirdi\n");
    await post(d.base, "/mode", { mode: "accept_all" });
    const r = await post(d.base, `/proposals/${proposals[0].id}/accept`, {});
    await post(d.base, "/mode", { mode: "ask" });
    expect(r.status).toBe(409);
    expect(readFileSync(join(session.worktree, "a.txt"), "utf8")).toBe("kullanıcı elle değiştirdi\n");
  });

  test("worktree dışına / DENY yoluna öneri bile oluşmaz", async () => {
    const f2 = fakeOllama(14213, { reply: writeAction("../../kaçış.txt", "x") });
    const d2 = await startDaemon({ port: 14214, providerPorts: [14213, 14218, 14219], env: { ...ydo.env, YAREN_SCHEDULER: "0" } });
    try {
      const s = (await (await post(d2.base, "/sessions", { project: repo, task: "kaçış" })).json()).session;
      const ev = await readSse(await post(d2.base, "/chat/stream", { session: s.id, text: "yaz" }));
      expect(ev.find((e) => e.ev === "action")?.data.result.status).toBe("denied");
      expect((await (await fetch(`${d2.base}/sessions/${s.id}/proposals`)).json()).proposals).toHaveLength(0);
    } finally {
      await d2.stop();
      f2.stop();
    }
  });
});
