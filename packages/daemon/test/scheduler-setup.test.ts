import { describe, expect, test } from "bun:test";
import { createScheduler } from "../src/scheduler-setup";

const pad = (n: number) => String(n).padStart(2, "0");
const currentHHMM = () => {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function setup(rowsInit: any[], opts: { knownSessions?: string[]; failBg?: boolean } = {}) {
  const rows = rowsInit;
  const runs: { sql: string; params: any[] }[] = [];
  const broadcasts: any[] = [];
  const reopened: string[] = [];
  const created: any[] = [];
  const bgCalls: any[] = [];
  const errors: string[] = [];
  const known = new Set(opts.knownSessions ?? []);
  let nextId = 1;

  const db: any = {
    query: (sql: string) => ({
      all: () => rows,
      get: (id: string) => rows.find((r) => r.id === id) ?? null,
    }),
    run: (sql: string, params: any[]) => {
      runs.push({ sql, params });
      if (sql.includes("SET session_id")) rows.find((r) => r.id === params[1])!.session_id = params[0];
      if (sql.includes("SET last_run_date")) rows.find((r) => r.id === params[1])!.last_run_date = params[0];
      if (sql.includes("SET enabled")) rows.find((r) => r.id === params[1])!.enabled = params[0];
    },
  };

  const scheduler = createScheduler({
    db,
    sessions: {
      get: (id: string) => (known.has(id) ? { id } : null),
      create: async (o: any) => {
        const id = `s-new-${nextId++}`;
        known.add(id);
        created.push({ id, ...o });
        return { id };
      },
      reopen: (id: string) => void reopened.push(id),
    },
    runInBackground: (async (sid: string, text: string, origin: string) => {
      bgCalls.push({ sid, text, origin });
      if (opts.failBg) throw new Error("boom");
    }) as any,
    broadcast: (ev, data) => void broadcasts.push({ ev, data }),
  });

  return { scheduler, rows, runs, broadcasts, reopened, created, bgCalls, errors };
}

const origError = console.error;
function captureConsoleError(): string[] {
  const errs: string[] = [];
  console.error = (...a: unknown[]) => void errs.push(a.map(String).join(" "));
  return errs;
}
const restoreConsole = () => void (console.error = origError);
const flush = () => new Promise((r) => setTimeout(r, 5));

describe("scheduler-setup — callback, oturum üretimi ve hata yolu", () => {
  test("session_id yoksa oturum açılır, UPDATE atılır, reopen ve runInBackground(sid,text,'schedule') çağrılır", async () => {
    const hhmm = currentHHMM();
    const s = setup([{ id: "sch1", text: "görev metni", time: hhmm, enabled: 1, last_run_date: null, session_id: null, created_at: 1 }]);
    await s.scheduler.tick();

    expect(s.created.length).toBe(1);
    expect(s.created[0].title).toBe(`⏰ ${hhmm} görev metni`);
    expect(s.created[0].title.length).toBeLessThanOrEqual(80);
    expect(s.runs.some((r) => r.sql.includes("SET session_id") && r.params[0] === "s-new-1" && r.params[1] === "sch1")).toBe(true);
    expect(s.reopened).toEqual(["s-new-1"]);
    expect(s.bgCalls).toEqual([{ sid: "s-new-1", text: "görev metni", origin: "schedule" }]);
  });

  test("session_id varsa ve oturum mevcutsa yeniden kullanılır; yeni oturum açılmaz/UPDATE yok", async () => {
    const hhmm = currentHHMM();
    const s = setup(
      [{ id: "sch2", text: "mevcut oturum", time: hhmm, enabled: 1, last_run_date: null, session_id: "s-old", created_at: 1 }],
      { knownSessions: ["s-old"] },
    );
    await s.scheduler.tick();

    expect(s.created).toEqual([]);
    expect(s.runs.some((r) => r.sql.includes("SET session_id"))).toBe(false);
    expect(s.reopened).toEqual(["s-old"]);
    expect(s.bgCalls).toEqual([{ sid: "s-old", text: "mevcut oturum", origin: "schedule" }]);
  });

  test("session_id var ama oturum artık yoksa yenisi açılır ve UPDATE ile bağlanır", async () => {
    const hhmm = currentHHMM();
    const s = setup([{ id: "sch3", text: "kayıp oturum", time: hhmm, enabled: 1, last_run_date: null, session_id: "s-gone", created_at: 1 }]);
    await s.scheduler.tick();
    expect(s.created.length).toBe(1);
    expect(s.runs.some((r) => r.sql.includes("SET session_id") && r.params[1] === "sch3")).toBe(true);
    expect(s.bgCalls[0].sid).toBe("s-new-1");
  });

  test("runInBackground hata verirse yutulur ve '[zamanlama] ...' console.error basılır", async () => {
    const hhmm = currentHHMM();
    const s = setup(
      [{ id: "sch4", text: "patlayan", time: hhmm, enabled: 1, last_run_date: null, session_id: "s1", created_at: 1 }],
      { knownSessions: ["s1"], failBg: true },
    );
    const errs = captureConsoleError();
    try {
      await s.scheduler.tick();
      await flush();
      expect(errs.some((e) => e.includes("[zamanlama] boom"))).toBe(true);
      expect(s.bgCalls.length).toBe(1);
    } finally {
      restoreConsole();
    }
  });

  test("scheduler broadcast bağlantısı korunur (değişiklikte 'schedules' olayı)", async () => {
    const hhmm = currentHHMM();
    const s = setup([{ id: "sch5", text: "x", time: hhmm, enabled: 1, last_run_date: null, session_id: null, created_at: 1 }]);
    s.scheduler.update("sch5", { enabled: false });
    expect(s.broadcasts.length).toBe(1);
    expect(s.broadcasts[0].ev).toBe("schedules");
    expect(typeof s.broadcasts[0].data.at).toBe("number");
    s.scheduler.stop(); // güvenli
  });
});
