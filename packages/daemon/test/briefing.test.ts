import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BriefingService, buildBriefing, localDayKey, MAX_BRIEFING_ITEMS } from "../src/briefing";
import { post, startDaemon, type Daemon } from "./helpers";

const day = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h, 0, 0);

describe("FAZ B — Sabah brifingi (saf üretici)", () => {
  test("boşken de çalışır, hata vermez, en fazla 5 madde döner", () => {
    const b = buildBriefing({}, day(2026, 12, 16));
    expect(b.date).toBe("2026-12-16");
    expect(b.items.length).toBeGreaterThan(0);
    expect(b.items.length).toBeLessThanOrEqual(MAX_BRIEFING_ITEMS);
    expect(b.message.length).toBeGreaterThan(0);
    expect(b.counts).toMatchObject({ todayTasks: 0, unfinished: 0, pendingApprovals: 0 });
    // tamamen bozuk/eksik girdi de çökertmez
    const b2 = buildBriefing({ tasks: [null as any, { title: "" }, { title: "x" }], agentTasks: [undefined as any], pendingApprovals: NaN }, day(2026, 12, 16));
    expect(b2.items.length).toBeGreaterThan(0);
    expect(b2.items.length).toBeLessThanOrEqual(MAX_BRIEFING_ITEMS);
  });

  test("bugünün görevleri + yarım kalanlar + onay bekleyenler; örnek cümle", () => {
    const now = day(2026, 12, 16, 8);
    const ts = now.getTime();
    const old = day(2026, 12, 15, 10).getTime();
    const b = buildBriefing(
      {
        tasks: [
          { id: 1, title: "rapor yaz", state: "active", created_at: ts, updated_at: ts },
          { id: 2, title: "testleri koştur", state: "active", created_at: ts, updated_at: ts },
          { id: 3, title: "sunum hazırla", state: "paused", created_at: ts, updated_at: ts },
          { id: 4, title: "eski biten", state: "completed", created_at: old, updated_at: old },
          { id: 5, title: "dünden yarım", state: "interrupted", created_at: old, updated_at: old },
        ],
        agentTasks: [{ id: "a1", title: "dosya taslağı", status: "plan", steps: [] }],
        pendingApprovals: 1,
      },
      now,
    );
    expect(b.counts.todayTasks).toBe(3);
    expect(b.counts.unfinished).toBe(2);
    expect(b.counts.pendingApprovals).toBe(2); // 1 izin kartı + 1 plan görevi
    expect(b.items[0]).toBe("Abi bugün 3 işin var, 2 tanesi yarım kalmış.");
    expect(b.items[1]).toBe("Onay bekleyen 2 iş var.");
    expect(b.items.length).toBeLessThanOrEqual(MAX_BRIEFING_ITEMS);
    expect(b.message).toContain("rapor yaz");
  });

  test("tek yarım kalan: 'biri yarım kalmış' ifadesi", () => {
    const now = day(2026, 12, 16, 8);
    const ts = now.getTime();
    const b = buildBriefing(
      {
        tasks: [
          { title: "a", state: "active", created_at: ts, updated_at: ts },
          { title: "b", state: "active", created_at: ts, updated_at: ts },
          { title: "c", state: "paused", created_at: ts, updated_at: ts },
        ],
      },
      now,
    );
    expect(b.items[0]).toBe("Abi bugün 3 işin var, biri yarım kalmış.");
  });
});

describe("FAZ B — BriefingService: günde 1 kez + en fazla 3 proaktif mesaj", () => {
  test("açılışta bir kez çalışır; ikinci çağrı yeni mesaj yayınlamaz; durum kalıcı", () => {
    const statePath = join(mkdtempSync(join(tmpdir(), "yaren-brief-")), "briefing.json");
    let now = day(2026, 12, 16, 7);
    const sent: any[] = [];
    const svc = new BriefingService(
      { getTasks: () => [], getAgentTasks: () => [], getPendingApprovals: () => 0 },
      { statePath, now: () => now, broadcast: (ev, data) => sent.push({ ev, data }) },
    );
    svc.start();
    svc.start(); // idempotent
    expect(sent.length).toBe(1);
    expect(sent[0].ev).toBe("briefing");
    expect(existsSync(statePath)).toBe(true);
    expect(svc.runIfNeeded().proactiveToday).toBe(1);
    expect(sent.length).toBe(1);
    svc.stop();

    // aynı gün yeni süreç: durum dosyası sayesinde tekrar yayın yok
    now = day(2026, 12, 16, 9);
    const sent2: any[] = [];
    const svc2 = new BriefingService({}, { statePath, now: () => now, broadcast: (ev, data) => sent2.push({ ev, data }) });
    svc2.runIfNeeded();
    expect(sent2.length).toBe(0);
    svc2.stop();

    // ertesi gün tekrar çalışır
    now = day(2026, 12, 17, 8);
    const sent3: any[] = [];
    const svc3 = new BriefingService({}, { statePath, now: () => now, broadcast: (ev, data) => sent3.push({ ev, data }) });
    svc3.runIfNeeded();
    expect(sent3.length).toBe(1);
    svc3.stop();
  });

  test("proaktif mesaj günde en fazla 3; ertesi gün sayaç sıfırlanır", () => {
    const statePath = join(mkdtempSync(join(tmpdir(), "yaren-brief-")), "briefing.json");
    let now = day(2026, 12, 16, 9);
    const sent: any[] = [];
    const svc = new BriefingService({}, { statePath, now: () => now, broadcast: (ev, data) => sent.push({ ev, data }) });
    expect(svc.notifyProactive("bir")).toBe(true);
    expect(svc.notifyProactive("iki")).toBe(true);
    expect(svc.notifyProactive("üç")).toBe(true);
    expect(svc.notifyProactive("dört")).toBe(false);
    expect(sent.length).toBe(3);
    expect(svc.get().proactiveToday).toBe(3);
    expect(svc.get().maxProactive).toBe(3);
    now = day(2026, 12, 17, 9);
    expect(svc.notifyProactive("yeni gün")).toBe(true);
    expect(sent.length).toBe(4);
    svc.stop();
  });

  test("bozuk durum dosyası ve boş deps ile start() çökmez", () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-brief-"));
    const statePath = join(dir, "briefing.json");
    Bun.write(statePath, "{bozuk json");
    expect(existsSync(statePath)).toBe(true);
    let svc!: BriefingService;
    expect(() => {
      svc = new BriefingService(undefined, { statePath });
      svc.start();
    }).not.toThrow();
    svc.stop();
    expect(localDayKey(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});

describe("FAZ B — GET /agent/briefing (daemon)", () => {
  const PORTS: [number, number, number] = [14495, 14496, 14497];
  const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_VOICE_PREWARM: "0" };
  let d: Daemon;

  beforeAll(async () => {
    d = await startDaemon({ port: PORTS[0], providerPorts: PORTS, env: { ...OFF } });
  });
  afterAll(() => d.stop());

  test("boşken de 200 döner; görev eklenince içerik güncellenir; <=5 madde", async () => {
    const r0 = await fetch(`${d.base}/agent/briefing`);
    expect(r0.status).toBe(200);
    const b0 = await r0.json();
    expect(Array.isArray(b0.items)).toBe(true);
    expect(b0.items.length).toBeGreaterThan(0);
    expect(b0.items.length).toBeLessThanOrEqual(5);
    expect(typeof b0.message).toBe("string");
    expect(b0.maxProactive).toBe(3);
    expect(b0.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await post(d.base, "/memory/tasks", { title: "sabah raporu" });
    const b1 = await (await fetch(`${d.base}/agent/briefing`)).json();
    expect(b1.items.length).toBeLessThanOrEqual(5);
    expect(b1.message).toContain("1 işin var");
    expect(b1.message).toContain("sabah raporu");
  });
});
