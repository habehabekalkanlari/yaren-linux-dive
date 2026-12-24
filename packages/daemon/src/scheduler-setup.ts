import type { BackgroundChat } from "./background-chat";
import type { Db } from "./db";
import { Scheduler } from "./scheduler";

/**
 * Zamanlanmış görevlerin kurulumu: Scheduler örneği + tetikleme callback'i.
 * Tek örnek createScheduler() ile kurulur; schedules route'ları, start() ve shutdown() aynı örneği kullanır.
 * Her zamanlama kendi oturumunu kullanır; yoksa açılır. Canlı mod AÇILMAZ.
 */
type SchedulerSessions = {
  get(id: string): unknown | null;
  create(opts: { title?: string }): Promise<{ id: string }>;
  reopen(id: string): void;
};

export type SchedulerSetupDeps = {
  db: Db;
  sessions: SchedulerSessions;
  runInBackground: BackgroundChat;
  broadcast: (ev: string, data: unknown) => void;
};

export function createScheduler(deps: SchedulerSetupDeps): Scheduler {
  const { db, sessions, runInBackground, broadcast } = deps;

  return new Scheduler(
    db,
    async (s) => {
      // Her zamanlama kendi oturumunu kullanır; yoksa açılır. Canlı mod AÇILMAZ.
      let sid = s.session_id && sessions.get(s.session_id) ? s.session_id : null;
      if (!sid) {
        sid = (await sessions.create({ title: `⏰ ${s.time} ${s.text}`.slice(0, 80) })).id;
        db.run("UPDATE schedules SET session_id = ? WHERE id = ?", [sid, s.id]);
      }
      sessions.reopen(sid);
      void runInBackground(sid, s.text, "schedule").catch((e) => console.error(`[zamanlama] ${(e as Error).message}`));
    },
    broadcast,
  );
}
