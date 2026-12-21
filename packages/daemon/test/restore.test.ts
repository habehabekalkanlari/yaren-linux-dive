import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeYdotool, waitPending } from "./fake-ydotool";
import { post, readSse, startDaemon } from "./helpers";

const ydo = fakeYdotool();
const port = 14200;
const providers: [number, number, number] = [14151, 14152, 14153];

describe("Kabul: yeniden başlatınca oturum + diff geri gelir", () => {
  let repo: string;
  let data: string;
  let wtRoot: string;
  const env = () => ({ ...ydo.env, YAREN_DATA_DIR: data, YAREN_WORKTREE_ROOT: wtRoot });

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "yaren-repo-"));
    const genv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
    const git = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, ...a], { env: genv });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "bir\n");
    git("add", ".");
    git("commit", "-q", "-m", "ilk");
  });

  test("oturum, mesajlar, not, worktree ve diff.patch kalıcı; ana repo temiz", async () => {
    const d1 = await startDaemon({ port, providerPorts: providers, env: ydo.env });
    data = d1.data;
    wtRoot = d1.worktreeRoot;
    const { session } = await (await post(d1.base, "/sessions", { project: repo, task: "Başlık Düzelt" })).json();
    expect(session.worktree).toBe(join(wtRoot, "baslik-duzelt", "repo"));
    writeFileSync(join(session.worktree, "a.txt"), "bir\niki\n"); // ajan worktree'de çalışır
    await readSse(await post(d1.base, "/chat/stream", { session: session.id, text: "/hedef a.txt'ye iki ekle" }));
    await readSse(await post(d1.base, "/chat/stream", { session: session.id, text: "devam #önemli" })); // model yok
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("bir\n");
    await d1.stop();

    const d2 = await startDaemon({ port, providerPorts: providers, env: env() });
    try {
      const list = (await (await fetch(`${d2.base}/sessions`)).json()).sessions;
      expect(list.map((s: any) => s.id)).toContain(session.id);
      const s = await (await fetch(`${d2.base}/sessions/${session.id}`)).json();
      expect(s.session.goal).toBe("a.txt'ye iki ekle");
      expect(s.messages.some((m: any) => m.content === "devam #önemli")).toBe(true);
      expect(s.notes.some((n: any) => n.text === "önemli")).toBe(true);
      expect(s.savedDiff).toContain("+iki");
      const st = await (await fetch(`${d2.base}/git/status?session=${session.id}`)).json();
      expect(st.ok).toBe(true);
      expect(st.diff).toContain("+iki");
      const dir = join(wtRoot, "baslik-duzelt");
      expect(existsSync(join(dir, "session.json"))).toBe(true);
      expect(readFileSync(join(dir, "diff.patch"), "utf8")).toContain("+iki");
    } finally {
      await d2.stop();
    }
  });

  test("askıdaki izin yeniden başlatmada reddedilmiş sayılır; canlı mod kapalı başlar", async () => {
    const d1 = await startDaemon({ port, providerPorts: providers, env: env() });
    await post(d1.base, "/live", { on: true, confirm: "CANLI" });
    post(d1.base, "/input/click", { x: 1, y: 1 }).catch(() => {});
    const id = await waitPending(d1.base);
    await d1.stop();
    const d2 = await startDaemon({ port, providerPorts: providers, env: env() });
    try {
      const p = await (await fetch(`${d2.base}/permissions`)).json();
      expect(p.pending.length).toBe(0);
      expect(p.history.find((h: any) => h.id === id).decision).toBe("timeout");
      expect((await (await fetch(`${d2.base}/status`)).json()).live).toBe(false);
      expect(ydo.realInput().some((c) => c.includes("-x 1 -y 1"))).toBe(false);
    } finally {
      await d2.stop();
    }
  });
});
