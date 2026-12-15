import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { isDue, localDate, Scheduler, type Schedule } from "../src/scheduler";

const at = (h: number, m: number, day = 15) => new Date(2026, 11, day, h, m, 0);
const sch = (o: Partial<Schedule> = {}) => ({ time: "09:00", enabled: 1, last_run_date: null, ...o });
const freshDb = () => openDb(join(mkdtempSync(join(tmpdir(), "yaren-sch-")), "t.db"));

describe("Zamanlama: saati gelmeden çalışmaz", () => {
  test("isDue saf kurallar", () => {
    expect(isDue(sch(), at(8, 59))).toBe(false); // saat gelmedi
    expect(isDue(sch(), at(9, 0))).toBe(true);
    expect(isDue(sch(), at(9, 4))).toBe(true);
    expect(isDue(sch(), at(9, 5))).toBe(false); // kaçırılan eski saat sonradan çalışmaz
    expect(isDue(sch({ enabled: 0 }), at(9, 0))).toBe(false); // pasif
    expect(isDue(sch({ last_run_date: localDate(at(9, 0)) }), at(9, 1))).toBe(false); // bugün çalıştı
    expect(isDue(sch({ last_run_date: localDate(at(9, 0, 14)) }), at(9, 0))).toBe(true); // dün çalıştı, bugün yine
    expect(isDue(sch({ time: "25:00" }), at(9, 0))).toBe(false);
  });

  test("tick: 08:59'da başlamaz, 09:00'da bir kez başlar, aynı gün tekrar başlamaz, pasifken başlamaz", async () => {
    const db = freshDb();
    let now = at(8, 0);
    const started: string[] = [];
    const s = new Scheduler(db, async (x) => void started.push(x.id), () => {}, () => now);
    const created = s.create({ text: "Gelen kutusunu özetle", time: "09:00" });
    expect(created.ok).toBe(true);
    now = at(8, 59);
    await s.tick();
    expect(started).toHaveLength(0);
    now = at(9, 0);
    await s.tick();
    await s.tick();
    now = at(9, 3);
    await s.tick();
    expect(started).toHaveLength(1);
    s.update(started[0], { enabled: false });
    now = at(9, 0, 16);
    await s.tick();
    expect(started).toHaveLength(1);
    db.close();
  });

  test("bugünün saati geçmişken eklenen zamanlama bugün hemen çalışmaz (sürpriz yok)", async () => {
    const db = freshDb();
    const started: string[] = [];
    let now = at(14, 0);
    const s = new Scheduler(db, async (x) => void started.push(x.id), () => {}, () => now);
    s.create({ text: "x", time: "09:00" });
    s.create({ text: "y", time: "14:00" });
    await s.tick();
    expect(started).toHaveLength(0);
    now = at(9, 0, 16);
    await s.tick();
    expect(started).toHaveLength(1);
    db.close();
  });

  test("geçersiz giriş reddedilir", () => {
    const db = freshDb();
    const s = new Scheduler(db, async () => {}, () => {});
    expect(s.create({ text: "", time: "09:00" }).ok).toBe(false);
    expect(s.create({ text: "x", time: "9:00" }).ok).toBe(false);
    expect(s.create({ text: "x", time: "24:00" }).ok).toBe(false);
    db.close();
  });
});
