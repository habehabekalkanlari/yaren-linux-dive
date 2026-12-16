import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentTasks, AGENT_STEP_ACTIONS, planAgentSteps } from "../src/agent";
import { post, startDaemon, type Daemon } from "./helpers";

const mkRoot = () => mkdtempSync(join(tmpdir(), "yaren-agent-"));
const noLog = (() => {}) as any;

describe("FAZ A — Agent çekirdeği: görev modeli + planlayıcı", () => {
  test("deterministik yerel planlayıcı yalnızca izinli adımlar üretir", () => {
    const read = planAgentSteps("src/a.ts dosyasını oku");
    expect(read[0]).toMatchObject({ action: "read", path: "src/a.ts", status: "pending" });
    const search = planAgentSteps("notlarda merhaba ara");
    expect(search[0].action).toBe("search");
    expect(search[0].query).toContain("merhaba");
    const draft = planAgentSteps("taslak yaz: yarın için plan");
    expect(draft[0].action).toBe("write_draft");
    const open = planAgentSteps("README.md aç");
    expect(open[0]).toMatchObject({ action: "open", target: "README.md" });
    const plan = planAgentSteps("merhaba de");
    expect(plan[0].action).toBe("plan_only");
    for (const s of [...read, ...search, ...draft, ...open, ...plan]) {
      expect(AGENT_STEP_ACTIONS).toContain(s.action);
    }
  });

  test("dry-run plan yan etki yapmaz; confirm sonrası read/search/write_draft çalışır", async () => {
    const root = mkRoot();
    writeFileSync(join(root, "notlar.txt"), "merhaba dünya\nyerel ajan\n");
    const events: any[] = [];
    const tasks = new AgentTasks((ev, data) => events.push({ ev, data }), undefined, noLog);
    const r = tasks.create({
      title: "notları incele",
      worktree: root,
      steps: [
        { action: "read", text: "notlar.txt oku", path: "notlar.txt" },
        { action: "search", text: "yerel ara", query: "yerel" },
        { action: "write_draft", text: "taslak", content: "taslak içerik" },
        { action: "plan_only", text: "sadece plan" },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const id = r.task.id;
    expect(r.task.status).toBe("plan");
    expect(r.task.steps.map((s) => s.status)).toEqual(["pending", "pending", "pending", "pending"]);
    expect(existsSync(join(root, ".yaren-drafts"))).toBe(false);

    const done = await tasks.confirm(id);
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.task.status).toBe("done");
    expect(done.task.steps.map((s) => s.status)).toEqual(["done", "done", "done", "done"]);
    expect(done.task.steps[0].result).toContain("merhaba dünya");
    expect(done.task.steps[1].result).toContain("notlar.txt:2");
    expect(done.task.steps[2].result).toContain("Taslak yazıldı");
    const draftRel = done.task.steps[2].result!.match(/Taslak yazıldı: (\S+)/)?.[1];
    expect(draftRel).toBeTruthy();
    expect(readFileSync(join(root, draftRel!), "utf8")).toBe("taslak içerik");
    expect(events.some((e) => e.ev === "agent:task" && e.data.task.status === "done")).toBe(true);
  });

  test("worktree dışı ve DENY yollar reddedilir; izin verilmeyen kritik eylemler kabul edilmez", async () => {
    const root = mkRoot();
    writeFileSync(join(root, ".env"), "GIZLI=1");
    const tasks = new AgentTasks(() => {}, undefined, noLog);

    for (const action of ["delete", "send", "calendar", "exec"]) {
      const r = tasks.create({ title: "kritik", worktree: root, steps: [{ action, text: "sil" }] });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("İzin verilmeyen eylem");
    }

    const outside = tasks.create({ title: "dışarı", worktree: root, steps: [{ action: "read", text: "oku", path: "../gizli.txt" }] });
    expect(outside.ok).toBe(true);
    if (outside.ok) {
      const r = await tasks.confirm(outside.task.id);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.task.status).toBe("failed");
        expect(r.task.steps[0].status).toBe("failed");
        expect(r.task.steps[0].error).toContain("Worktree dışına");
      }
    }

    const denied = tasks.create({ title: "env", worktree: root, steps: [{ action: "read", text: "oku", path: ".env" }] });
    expect(denied.ok).toBe(true);
    if (denied.ok) {
      const r = await tasks.confirm(denied.task.id);
      if (r.ok) {
        expect(r.task.status).toBe("failed");
        expect(r.task.steps[0].error).toContain("DENY");
      }
    }
  });

  test("open adımı ikinci onay ister (needs_confirm/waiting_confirm); pause/resume/cancel çalışır", async () => {
    const root = mkRoot();
    writeFileSync(join(root, "belge.txt"), "içerik");
    const opened: string[] = [];
    const tasks = new AgentTasks(() => {}, async (p) => (opened.push(p), { ok: true, output: "açıldı" }), noLog);
    const r = tasks.create({ title: "belgeyi aç", worktree: root, steps: [{ action: "open", text: "belge.txt aç", path: "belge.txt" }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const id = r.task.id;

    const first = await tasks.confirm(id);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.task.status).toBe("waiting_confirm");
    expect(first.task.steps[0].status).toBe("needs_confirm");
    expect(opened).toEqual([]);

    expect(tasks.pause(id).ok).toBe(true);
    const resumed = await tasks.resume(id);
    expect(resumed.ok).toBe(true);
    if (resumed.ok) expect(resumed.task.status).toBe("waiting_confirm");
    expect(opened).toEqual([]);

    const second = await tasks.confirm(id);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.task.status).toBe("done");
    expect(opened).toEqual([join(root, "belge.txt")]);

    const p = tasks.create({ title: "iptal", steps: [{ action: "plan_only", text: "plan" }] });
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(tasks.cancel(p.task.id).ok).toBe(true);
      const after = await tasks.confirm(p.task.id);
      expect(after.ok).toBe(false);
      if (!after.ok) expect(after.code).toBe(409);
    }
  });
});

describe("FAZ A — Agent API (daemon): plan → onay → sonuç", () => {
  const PORTS: [number, number, number] = [14490, 14491, 14492];
  const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_VOICE_PREWARM: "0" };
  let d: Daemon;
  let root: string;
  let marker: string;

  beforeAll(async () => {
    root = mkRoot();
    writeFileSync(join(root, "notlar.txt"), "merhaba dünya\nyerel ajan testi\n");
    marker = join(mkRoot(), "opened.txt");
    const opener = join(mkRoot(), "fake-open.sh");
    writeFileSync(opener, `#!/bin/sh\necho "$1" >> "${marker}"\nexit 0\n`);
    chmodSync(opener, 0o755);
    d = await startDaemon({ port: PORTS[0], providerPorts: PORTS, env: { ...OFF, YAREN_OPEN_BIN: opener } });
  });
  afterAll(() => d.stop());

  test("plan yan etki yok; confirm adımları çalıştırır; audit yazılır; hatalar 400/404", async () => {
    const res = await post(d.base, "/agent/tasks", {
      title: "notları incele",
      worktree: root,
      steps: [
        { action: "read", text: "notlar.txt oku", path: "notlar.txt" },
        { action: "search", text: "yerel ara", query: "yerel" },
        { action: "write_draft", text: "taslak yaz", content: "deneme taslağı" },
      ],
    });
    expect(res.status).toBe(200);
    const created = await res.json();
    expect(created.task.status).toBe("plan");
    expect(created.task.steps.every((s: any) => s.status === "pending")).toBe(true);
    expect(existsSync(join(root, ".yaren-drafts"))).toBe(false);

    const list = await (await fetch(`${d.base}/agent/tasks`)).json();
    expect(list.tasks.some((t: any) => t.id === created.task.id)).toBe(true);
    const one = await (await fetch(`${d.base}/agent/tasks/${created.task.id}`)).json();
    expect(one.task.id).toBe(created.task.id);

    const doneRes = await post(d.base, `/agent/tasks/${created.task.id}/confirm`, {});
    expect(doneRes.status).toBe(200);
    const done = await doneRes.json();
    expect(done.task.status).toBe("done");
    expect(done.task.steps.every((s: any) => s.status === "done")).toBe(true);
    expect(done.task.steps[0].result).toContain("merhaba dünya");
    expect(done.task.steps[1].result).toContain("notlar.txt:2");
    expect(d.audit().some((a) => a.eylem === "agent" && a.sonuc.includes("plan oluşturuldu"))).toBe(true);
    expect(d.audit().some((a) => a.eylem === "agent" && a.sonuc.includes("görev tamamlandı"))).toBe(true);

    const badAction = await post(d.base, "/agent/tasks", { title: "sil", worktree: root, steps: [{ action: "delete", text: "sil" }] });
    expect(badAction.status).toBe(400);
    expect((await fetch(`${d.base}/agent/tasks/yok`)).status).toBe(404);
    expect((await post(d.base, "/agent/tasks/yok/confirm", {})).status).toBe(404);
  });

  test("open adımı ilk onayda bekler, ikinci onayda açılır", async () => {
    const created = await (
      await post(d.base, "/agent/tasks", { title: "aç", worktree: root, steps: [{ action: "open", text: "notlar.txt aç", path: "notlar.txt" }] })
    ).json();
    const first = await (await post(d.base, `/agent/tasks/${created.task.id}/confirm`, {})).json();
    expect(first.task.status).toBe("waiting_confirm");
    expect(first.task.steps[0].status).toBe("needs_confirm");
    expect(existsSync(marker)).toBe(false);

    const second = await (await post(d.base, `/agent/tasks/${created.task.id}/confirm`, {})).json();
    expect(second.task.status).toBe("done");
    expect(readFileSync(marker, "utf8")).toContain(join(root, "notlar.txt"));
  });
});
