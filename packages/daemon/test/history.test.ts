import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeYdotool } from "./fake-ydotool";
import { makeRepo, post, readSse, startDaemon } from "./helpers";

const ydo = fakeYdotool();

describe("Kabul: Görev Geçmişi", () => {
  test("dünkü görev: bitir → yeniden başlat → Geçmiş'ten aç → oturum + hedef + diff geri gelir", async () => {
    const repo = makeRepo({ "not.md": "eski\n" });
    const env = { ...ydo.env, YAREN_SCHEDULER: "0" };
    const d1 = await startDaemon({ port: 14221, providerPorts: [14228, 14229, 14230], env });
    const data = d1.data;
    const wtRoot = d1.worktreeRoot;
    const s = (await (await post(d1.base, "/sessions", { project: repo, task: "dünkü görev" })).json()).session;
    const other = (await (await post(d1.base, "/sessions", { title: "başka iş" })).json()).session;
    writeFileSync(join(s.worktree, "not.md"), "eski\nyeni satır\n");
    await readSse(await post(d1.base, "/chat/stream", { session: s.id, text: "/hedef notu güncelle" }));
    await readSse(await post(d1.base, "/chat/stream", { session: s.id, text: "devam et" }));
    expect((await post(d1.base, `/sessions/${s.id}/finish`, {})).status).toBe(200);

    // açık listeden çıktı, Geçmiş'te
    expect((await (await fetch(`${d1.base}/sessions`)).json()).sessions.map((x: any) => x.id)).not.toContain(s.id);
    expect((await (await fetch(`${d1.base}/history`)).json()).sessions.map((x: any) => x.id)).toContain(s.id);
    await d1.stop();

    // "dün" bitmiş gibi: finished_at'i 1 gün geriye çek (gerçek DB'de)
    const db = new Database(join(data, "dive.db"));
    db.run("UPDATE sessions SET finished_at = ? WHERE id = ?", [Date.now() - 86_400_000, s.id]);
    db.close();

    const d2 = await startDaemon({ port: 14221, providerPorts: [14228, 14229, 14230], env: { ...env, YAREN_DATA_DIR: data, YAREN_WORKTREE_ROOT: wtRoot } });
    try {
      const hist = (await (await fetch(`${d2.base}/history`)).json()).sessions;
      const h = hist.find((x: any) => x.id === s.id);
      expect(h).toBeTruthy();
      expect(new Date(h.finished_at).toDateString()).toBe(new Date(Date.now() - 86_400_000).toDateString());

      // Geçmiş'ten aç (UI: reopen + open)
      expect((await post(d2.base, `/sessions/${s.id}/reopen`, {})).status).toBe(200);
      const got = await (await fetch(`${d2.base}/sessions/${s.id}`)).json();
      expect(got.session.goal).toBe("notu güncelle");
      expect(got.messages.some((m: any) => m.content === "devam et")).toBe(true);
      expect(got.savedDiff).toContain("+yeni satır");
      const st = await (await fetch(`${d2.base}/git/status?session=${s.id}`)).json();
      expect(st.diff).toContain("+yeni satır");
      expect(readFileSync(join(repo, "not.md"), "utf8")).toBe("eski\n"); // ana repo temiz
      // tekrar açık işlerde
      expect((await (await fetch(`${d2.base}/sessions`)).json()).sessions.map((x: any) => x.id)).toContain(s.id);

      // Silme: SADECE bu görevin oturumu + diff'i
      await post(d2.base, `/sessions/${s.id}/finish`, {});
      const dir = join(wtRoot, "dunku-gorev");
      expect(existsSync(join(dir, "diff.patch"))).toBe(true);
      expect((await fetch(`${d2.base}/sessions/${s.id}`, { method: "DELETE" })).status).toBe(200);
      expect((await fetch(`${d2.base}/sessions/${s.id}`)).status).toBe(404);
      expect(existsSync(join(dir, "diff.patch"))).toBe(false);
      expect(existsSync(join(dir, "session.json"))).toBe(false);
      expect(existsSync(join(dir, "repo", "not.md"))).toBe(true); // worktree deposu korunur
      expect((await fetch(`${d2.base}/sessions/${other.id}`)).status).toBe(200); // diğer görev duruyor
      expect(d2.audit().some((a) => a.eylem === "gorev" && a.sonuc.startsWith("silindi"))).toBe(true);
    } finally {
      await d2.stop();
    }
  });
});
