import { audit } from "./audit";
import type { Db } from "./db";
import { redact } from "./redact";

/**
 * Zamanlanmış görevler: "her gün HH:MM". Basit ve güvenli:
 *  - Saat gelmeden ÇALIŞMAZ (gün içinde HH:MM'den önce tetiklenmez; günde en fazla bir kez).
 *  - Uygulama o saatte kapalıysa kaçırılan çalıştırma sonradan YAPILMAZ (sürpriz yok).
 *  - Başlatma normal sohbet yolundan geçer: fare/klavye dry-run, her eylem izin kartı bekler.
 *    Zamanlanmış görev canlı modu AÇAMAZ.
 */
export type Schedule = {
  id: string;
  text: string;
  time: string; // HH:MM
  enabled: number;
  last_run_date: string | null;
  session_id: string | null;
  created_at: number;
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const pad = (n: number) => String(n).padStart(2, "0");
export const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Bu dakikada çalışmalı mı? (saf fonksiyon — test edilir) */
export function isDue(s: Pick<Schedule, "time" | "enabled" | "last_run_date">, now: Date): boolean {
  if (!s.enabled || !TIME_RE.test(s.time)) return false;
  if (s.last_run_date === localDate(now)) return false;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const at = minutesOf(s.time);
  // sadece hedef dakikadan itibaren 5 dk'lık pencerede (kaçırılan eski saatler sonradan çalışmaz)
  return nowMin >= at && nowMin < at + 5;
}

export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(
    private db: Db,
    private start: (s: Schedule) => Promise<void>,
    private broadcast: (ev: string, d: unknown) => void,
    private now: () => Date = () => new Date(),
  ) {}

  list() {
    return this.db.query<Schedule, []>("SELECT * FROM schedules ORDER BY time, created_at").all();
  }

  create(b: { text?: unknown; time?: unknown; enabled?: unknown }): { ok: true; schedule: Schedule } | { ok: false; error: string } {
    const text = typeof b.text === "string" ? b.text.trim().slice(0, 2000) : "";
    const time = typeof b.time === "string" ? b.time.trim() : "";
    if (!text) return { ok: false, error: "Görev metni boş" };
    if (!TIME_RE.test(time)) return { ok: false, error: "Saat SS:DD biçiminde olmalı (ör. 09:00)" };
    const id = crypto.randomUUID();
    // Bugünün saati geçmişse bugün tetiklenmesin: last_run_date = bugün
    const now = this.now();
    const passed = now.getHours() * 60 + now.getMinutes() >= minutesOf(time);
    this.db.run("INSERT INTO schedules(id, text, time, enabled, last_run_date, created_at) VALUES(?,?,?,?,?,?)", [
      id,
      redact(text),
      time,
      b.enabled === false ? 0 : 1,
      passed ? localDate(now) : null,
      Date.now(),
    ]);
    audit({ model: null, action: "zamanlama", command: `${time} ${redact(text).slice(0, 120)}`, result: "eklendi" });
    this.changed();
    return { ok: true, schedule: this.get(id)! };
  }

  get(id: string) {
    return this.db.query<Schedule, [string]>("SELECT * FROM schedules WHERE id = ?").get(id) ?? null;
  }

  update(id: string, b: { text?: unknown; time?: unknown; enabled?: unknown }) {
    const s = this.get(id);
    if (!s) return { ok: false as const, error: "Zamanlama yok" };
    if (typeof b.text === "string" && b.text.trim()) this.db.run("UPDATE schedules SET text = ? WHERE id = ?", [redact(b.text.trim().slice(0, 2000)), id]);
    if (typeof b.time === "string") {
      if (!TIME_RE.test(b.time)) return { ok: false as const, error: "Saat SS:DD biçiminde olmalı" };
      this.db.run("UPDATE schedules SET time = ? WHERE id = ?", [b.time, id]);
    }
    if (typeof b.enabled === "boolean") this.db.run("UPDATE schedules SET enabled = ? WHERE id = ?", [b.enabled ? 1 : 0, id]);
    this.changed();
    return { ok: true as const, schedule: this.get(id)! };
  }

  remove(id: string) {
    this.db.run("DELETE FROM schedules WHERE id = ?", [id]);
    this.changed();
  }

  /** Dakikalık kontrol. Aynı gün ikinci kez çalışmaz (last_run_date önce yazılır). */
  async tick() {
    const now = this.now();
    for (const s of this.list()) {
      if (!isDue(s, now)) continue;
      this.db.run("UPDATE schedules SET last_run_date = ? WHERE id = ?", [localDate(now), s.id]);
      audit({ model: null, action: "zamanlama", command: `${s.time} ${s.text.slice(0, 120)}`, result: "başlatıldı (dry-run, izin kartı bekler)" });
      try {
        await this.start(s);
      } catch (e) {
        audit({ model: null, action: "zamanlama", command: s.text.slice(0, 120), result: `hata: ${(e as Error).message}` });
      }
    }
  }

  run() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 30_000);
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private changed() {
    this.broadcast("schedules", { at: Date.now() });
  }
}
