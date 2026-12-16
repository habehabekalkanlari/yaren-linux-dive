import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentActivityText, isAgentPauseCommand, pickLatestAgentTask } from "../../ui/src/agentActivity";
import { post, readSse, startDaemon, type Daemon } from "./helpers";

describe("FAZ C — Ada activity durum satırı (saf mantık)", () => {
  test("plan/waiting_confirm → 'Plan hazır, onayın bekleniyor'", () => {
    expect(agentActivityText({ status: "plan" })).toBe("Plan hazır, onayın bekleniyor");
    expect(agentActivityText({ status: "waiting_confirm" })).toBe("Plan hazır, onayın bekleniyor");
  });

  test("running → 'Çalışıyor: Adım X/Y'", () => {
    expect(
      agentActivityText({
        status: "running",
        steps: [{ status: "done" }, { status: "running" }, { status: "pending" }, { status: "pending" }],
      }),
    ).toBe("Çalışıyor: Adım 2/4");
    expect(agentActivityText({ status: "running", steps: [{ status: "done" }, { status: "pending" }] })).toBe("Çalışıyor: Adım 2/2");
    expect(agentActivityText({ status: "running", steps: [] })).toBe("Çalışıyor: Adım 1/1");
  });

  test("done → 'Bitti'; paused/cancelled → 'Durduruldu'; failed → 'Hata'; yok → null", () => {
    expect(agentActivityText({ status: "done" })).toBe("Bitti");
    expect(agentActivityText({ status: "paused" })).toBe("Durduruldu");
    expect(agentActivityText({ status: "cancelled" })).toBe("Durduruldu");
    expect(agentActivityText({ status: "failed" })).toBe("Hata");
    expect(agentActivityText(null)).toBeNull();
    expect(agentActivityText({})).toBeNull();
  });

  test("pickLatestAgentTask aktif görevi seçer; 'dur' komutu tanınır", () => {
    const tasks = [{ id: "1", status: "done" }, { id: "2", status: "running" }];
    expect(pickLatestAgentTask(tasks)?.id).toBe("2");
    expect(pickLatestAgentTask([{ id: "1", status: "done" }])?.id).toBe("1");
    expect(pickLatestAgentTask([])).toBeNull();
    for (const c of ["dur", "Dur", "DURDUR", "stop", "duraklat", "dur."]) expect(isAgentPauseCommand(c)).toBe(true);
    for (const c of ["dur bakalım", "merhaba", ""]) expect(isAgentPauseCommand(c)).toBe(false);
  });
});

describe("FAZ C — agent:task SSE + dur duraklat (daemon)", () => {
  const PORTS: [number, number, number] = [14498, 14499, 14500];
  const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_VOICE_PREWARM: "0" };
  let d: Daemon;

  beforeAll(async () => {
    d = await startDaemon({ port: PORTS[0], providerPorts: PORTS, env: { ...OFF } });
  });
  afterAll(() => d.stop());

  test("waiting_confirm durumundaki görev pause edilir; SSE agent:task olayı yayınlanır", async () => {
    const root = mkdtempSync(join(tmpdir(), "yaren-activity-"));
    const sse = await fetch(`${d.base}/events`);
    const statuses: string[] = [];
    const untilWaiting = readSse(
      sse,
      (ev, data) => {
        if (ev === "agent:task" && data?.task?.title === "dur testi") statuses.push(data.task.status);
      },
      () => statuses.includes("waiting_confirm"),
    );
    // waiting_confirm durumuna gelen görev pause edilebilir (UI 'dur' komutunun çağırdığı uç)
    const created = await (await post(d.base, "/agent/tasks", { title: "dur testi", worktree: root, steps: [{ action: "open", text: "aç", path: "." }] })).json();
    const first = await (await post(d.base, `/agent/tasks/${created.task.id}/confirm`, {})).json();
    expect(first.task.status).toBe("waiting_confirm");
    await untilWaiting;
    expect(statuses).toContain("waiting_confirm");
    const paused = await (await post(d.base, `/agent/tasks/${created.task.id}/pause`, {})).json();
    expect(paused.task.status).toBe("paused");
  });

  test("SSE agent:task plan→done olaylarını sırayla yayınlar", async () => {
    const sse = await fetch(`${d.base}/events`);
    const statuses: string[] = [];
    const p = readSse(
      sse,
      (ev, data) => {
        if (ev === "agent:task" && data?.task?.title === "sse testi") statuses.push(data.task.status);
      },
      () => statuses.includes("done"),
    );
    const created = await (await post(d.base, "/agent/tasks", { title: "sse testi", steps: [{ action: "plan_only", text: "plan" }] })).json();
    expect(created.task.status).toBe("plan");
    await post(d.base, `/agent/tasks/${created.task.id}/confirm`, {});
    await p;
    expect(statuses).toContain("plan");
    expect(statuses).toContain("done");
  });
});
