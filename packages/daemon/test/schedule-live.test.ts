import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeYdotool } from "./fake-ydotool";
import { fakeOllama, post, startDaemon } from "./helpers";

const ydo = fakeYdotool();
const CLICK = 'Tıklıyorum.\n```action\n{"action":"click","x":10,"y":20,"target":"Gönder"}\n```';

/** Daemon'un gördüğü yerel saat (bun test kendi Date'ini UTC çalıştırır; daemon süreci sistem saat dilimini kullanır). */
function daemonHHMM() {
  const r = Bun.spawnSync(["bun", "-e", 'const d=new Date();process.stdout.write(String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0"))'], { env: process.env });
  return r.stdout.toString().trim();
}

describe("Kabul: zamanlanmış görev — canlı izinsiz başlamaz", () => {
  let fake: ReturnType<typeof fakeOllama>;
  beforeAll(() => {
    fake = fakeOllama(14231, { reply: CLICK });
  });
  afterAll(() => fake.stop());

  test("API: ekle / pasifleştir; geçersiz saat reddedilir", async () => {
    const d = await startDaemon({ port: 14232, providerPorts: [14231, 14238, 14239], env: { ...ydo.env, YAREN_SCHEDULER: "0" } });
    try {
      expect((await post(d.base, "/schedules", { text: "x", time: "9:00" })).status).toBe(400);
      const r = await (await post(d.base, "/schedules", { text: "Gelen kutusunu özetle", time: "09:00" })).json();
      expect(r.schedule.enabled).toBe(1);
      const p = await fetch(`${d.base}/schedules/${r.schedule.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      expect((await p.json()).schedule.enabled).toBe(0);
    } finally {
      await d.stop();
    }
  });

  test("saati gelen görev dry-run başlar: tıklama fareyi oynatmaz, canlı mod kapalı kalır", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-sch-live-"));
    const env = { ...ydo.env, YAREN_DATA_DIR: dir, YAREN_WORKTREE_ROOT: mkdtempSync(join(tmpdir(), "yaren-sch-wt-")) };
    // DB'yi oluştur, sonra "şimdi" saatli bir zamanlama koy
    const pre = await startDaemon({ port: 14233, providerPorts: [14231, 14238, 14239], env: { ...env, YAREN_SCHEDULER: "0" } });
    await pre.stop();
    const hhmm = daemonHHMM();
    const db = new Database(join(dir, "dive.db"));
    db.run("INSERT INTO schedules(id, text, time, enabled, last_run_date, created_at) VALUES('s1','Gönder düğmesine bas',?,1,NULL,?)", [hhmm, Date.now()]);
    db.close();

    const before = ydo.realInput().length;
    const d = await startDaemon({ port: 14233, providerPorts: [14231, 14238, 14239], env });
    try {
      let sess: any = null;
      for (let i = 0; i < 80 && !sess; i++) {
        await Bun.sleep(100);
        sess = (await (await fetch(`${d.base}/sessions`)).json()).sessions.find((x: any) => x.title.includes("Gönder düğmesine bas"));
      }
      expect(sess).toBeTruthy();
      let msgs: any[] = [];
      for (let i = 0; i < 80; i++) {
        await Bun.sleep(100);
        msgs = (await (await fetch(`${d.base}/sessions/${sess.id}`)).json()).messages;
        if (msgs.some((m) => m.content.startsWith("Dry-run planı"))) break;
      }
      expect(msgs.some((m) => m.role === "user" && m.meta?.origin === "schedule")).toBe(true);
      expect(msgs.some((m) => m.content.startsWith("Dry-run planı"))).toBe(true);
      expect(ydo.realInput().length).toBe(before); // fare oynamadı
      expect((await (await fetch(`${d.base}/status`)).json()).live).toBe(false);
      expect(d.audit().some((a) => a.eylem === "zamanlama" && a.sonuc.startsWith("başlatıldı"))).toBe(true);
      expect(d.audit().some((a) => a.eylem === "click" && a.karar === "dry_run")).toBe(true);
    } finally {
      await d.stop();
    }
  });
});
