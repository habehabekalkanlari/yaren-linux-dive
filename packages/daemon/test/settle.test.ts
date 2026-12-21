import { describe, expect, test } from "bun:test";
import { TaskService, type TaskIO, type TaskStep } from "../src/task";
import { SETTLE_INTERVAL_MS, SETTLE_MAX_MS, SETTLE_NOTICE_MS, WINDOW_WAIT_NOTICE, waitForSettle, type SettleConfig, type WindowSnapshot } from "../src/settle";

const snap = (titles: string[], active: string | null = titles[0] ?? null): WindowSnapshot => ({ titles, active });

/** Sahte zamanlayıcı: uyku gerçek zamanı beklemez, saati ilerletir. */
function fakeClock() {
  const state = { t: 0, sleeps: [] as number[] };
  const sleep = async (ms: number) => {
    state.sleeps.push(ms);
    state.t += ms;
  };
  return { state, now: () => state.t, sleep };
}

function sequenceProbe(items: WindowSnapshot[]) {
  let i = 0;
  const calls: number[] = [];
  const probe = async () => {
    calls.push(i);
    const v = items[Math.min(i, items.length - 1)];
    i++;
    return v;
  };
  return { probe, calls };
}

describe("waitForSettle — adım arası pencere yerleşmesi", () => {
  test("iki ardışık yoklama aynıysa yerleşti sayılır ve 150 ms sonra devam eder", async () => {
    const clock = fakeClock();
    const p = sequenceProbe([snap(["A"]), snap(["B"]), snap(["B"])]);
    const r = await waitForSettle({ probe: p.probe, now: clock.now, sleep: clock.sleep });
    expect(r).toEqual({ settled: true, cancelled: false, changed: true, elapsedMs: 300, polls: 3, noticed: false });
    expect(clock.state.sleeps).toEqual([SETTLE_INTERVAL_MS, SETTLE_INTERVAL_MS]);
  });

  test("pencere değişmediyse bekleme kısa sürer (tek aralık)", async () => {
    const clock = fakeClock();
    const p = sequenceProbe([snap(["A"]), snap(["A"])]);
    const r = await waitForSettle({ probe: p.probe, now: clock.now, sleep: clock.sleep });
    expect(r.settled).toBe(true);
    expect(r.changed).toBe(false);
    expect(r.elapsedMs).toBe(SETTLE_INTERVAL_MS);
    expect(r.polls).toBe(2);
    expect(r.noticed).toBe(false);
  });

  test("sürekli değişen listede 3 saniye sınırında durur ve yine devam eder", async () => {
    const clock = fakeClock();
    let n = 0;
    const notices: number[] = [];
    const r = await waitForSettle({
      probe: async () => snap([`P${n++}`]),
      now: clock.now,
      sleep: clock.sleep,
      onNotice: () => notices.push(clock.now()),
    });
    expect(r.settled).toBe(false);
    expect(r.cancelled).toBe(false);
    expect(r.changed).toBe(true);
    expect(r.elapsedMs).toBe(SETTLE_MAX_MS);
    expect(r.elapsedMs).toBe(3000);
    expect(r.polls).toBe(21);
    // Bekleme 1 saniyeyi geçince tek bir kısa not.
    expect(notices).toHaveLength(1);
    expect(notices[0]).toBeGreaterThanOrEqual(SETTLE_NOTICE_MS);
  });

  test("bekleme sırasında iptal bekleme bitmeden döner", async () => {
    const clock = fakeClock();
    const ctrl = new AbortController();
    const p = sequenceProbe([snap(["A"]), snap(["B"]), snap(["C"])]);
    const r = await waitForSettle({
      probe: p.probe,
      signal: ctrl.signal,
      now: clock.now,
      sleep: async (ms) => {
        clock.state.t += ms;
        ctrl.abort();
      },
    });
    expect(r.cancelled).toBe(true);
    expect(r.settled).toBe(false);
    expect(r.polls).toBe(1); // iptalden sonra yeni yoklama yapılmadı
    expect(r.elapsedMs).toBe(SETTLE_INTERVAL_MS);
  });

  test("probe yoksa bekleme yapılmaz", async () => {
    const r = await waitForSettle({});
    expect(r).toEqual({ settled: true, cancelled: false, changed: false, elapsedMs: 0, polls: 0, noticed: false });
  });
});

type HarnessOpts = { settle: SettleConfig };

function harness(opts: HarnessOpts) {
  const events: { text: string; kind?: string }[] = [];
  const guideCalls: string[] = [];
  let probes = 0;
  const probe = opts.settle.probe;
  const settle: SettleConfig = { ...opts.settle, probe: probe ? async () => { probes++; return probe(); } : undefined };

  const svc = new TaskService({
    guide: async (query) => {
      guideCalls.push(query);
      return {
        result: { found: true, name: query, role: "push button", x: 1, y: 1, width: 10, height: 10 },
        speech: `${query} burada abi.`,
      };
    },
    press: {
      async request(query) {
        return { status: "awaiting" as const, message: `${query} düğmesine basayım mı abi?`, output: "{}" };
      },
      async reply(session) {
        return {
          outcome: "approved" as const,
          session,
          query: "Yenile",
          name: "Yenile",
          role: "push button",
          message: "Bastım abi.",
          press: { ok: true, pressed: true },
        };
      },
      cancel: () => false,
    },
    type: {
      async request(query, _text, _enter, _session) {
        return { status: "awaiting" as const, message: `${query} alanına yazayım mı abi?`, output: "{}" };
      },
      async reply(session) {
        return {
          outcome: "approved" as const,
          session,
          query: "Deneme",
          name: "Deneme",
          role: "text",
          text: "kediler",
          message: "Yazdım abi.",
          type: { ok: true, found: true, written: true, verified: true, actual: "kediler" },
        };
      },
      cancel: () => false,
    },
    settle,
  });
  const io: TaskIO = {
    session: "s1",
    step: (text, kind) => events.push({ text, kind }),
    speak: () => {},
  };
  return { svc, io, events, guideCalls, probeCount: () => probes };
}

const PRESS: TaskStep = { action: "press_element", query: "Yenile" };
const GUIDE: TaskStep = { action: "guide_element", query: "Deneme" };
const TYPE: TaskStep = { action: "type_element", query: "Deneme", text: "kediler" };

describe("run_task — zincir adımları arasında yerleşme beklemesi", () => {
  test("onaylı press sonrası sıradaki adım ancak pencere listesi yerleşince çalışır", async () => {
    const clock = fakeClock();
    const p = sequenceProbe([snap(["Eski"]), snap(["Yeni"]), snap(["Yeni"])]);
    const t = harness({ settle: { probe: p.probe, now: clock.now, sleep: clock.sleep } });
    expect((await t.svc.start([PRESS, GUIDE], t.io)).outcome).toBe("awaiting");
    expect(t.guideCalls).toEqual([]);

    const r = await t.svc.reply("s1", "bas", t.io);
    expect(r?.outcome).toBe("completed");
    expect(t.probeCount()).toBe(3);
    expect(t.guideCalls).toEqual(["Deneme"]); // bekleme bittikten sonra
    expect(t.events.map((e) => e.text)).toContain("2. adım tamam abi");
  });

  test("onaylı type sonrası da aynı bekleme geçerlidir", async () => {
    const clock = fakeClock();
    const p = sequenceProbe([snap(["A"]), snap(["A"])]);
    const t = harness({ settle: { probe: p.probe, now: clock.now, sleep: clock.sleep } });
    await t.svc.start([TYPE, GUIDE], t.io);
    const r = await t.svc.reply("s1", "yaz", t.io);
    expect(r?.outcome).toBe("completed");
    expect(t.probeCount()).toBe(2);
    expect(clock.state.t).toBe(SETTLE_INTERVAL_MS);
    expect(t.guideCalls).toEqual(["Deneme"]);
  });

  test("3 saniye sınırında yerleşmese de zincir devam eder ve durmaz", async () => {
    const clock = fakeClock();
    let n = 0;
    const t = harness({
      settle: { probe: async () => snap([`P${n++}`]), now: clock.now, sleep: clock.sleep, noticeAfterMs: SETTLE_NOTICE_MS },
    });
    await t.svc.start([PRESS, GUIDE], t.io);
    const r = await t.svc.reply("s1", "bas", t.io);
    expect(r?.outcome).toBe("completed");
    expect(clock.state.t).toBe(SETTLE_MAX_MS);
    expect(t.guideCalls).toEqual(["Deneme"]);
  });

  test("uzun beklemede sohbete kısa not düşülür; kısa beklemede sessiz kalınır", async () => {
    const slow = fakeClock();
    let n = 0;
    const slowTask = harness({ settle: { probe: async () => snap([`P${n++}`]), now: slow.now, sleep: slow.sleep } });
    await slowTask.svc.start([PRESS, GUIDE], slowTask.io);
    await slowTask.svc.reply("s1", "bas", slowTask.io);
    const notes = slowTask.events.filter((e) => e.text === WINDOW_WAIT_NOTICE);
    expect(notes).toHaveLength(1);
    expect(notes[0].kind).toBe("info");

    const quick = fakeClock();
    const p = sequenceProbe([snap(["A"]), snap(["A"])]);
    const quickTask = harness({ settle: { probe: p.probe, now: quick.now, sleep: quick.sleep } });
    await quickTask.svc.start([PRESS, GUIDE], quickTask.io);
    await quickTask.svc.reply("s1", "bas", quickTask.io);
    expect(quickTask.events.map((e) => e.text)).not.toContain(WINDOW_WAIT_NOTICE);
  });

  test("bekleme sırasında dur/iptal zinciri anında durdurur; sıradaki adım çalışmaz", async () => {
    let sleepStarted = false;
    const t = harness({
      settle: {
        probe: async () => snap([String(Math.random())]),
        sleep: (_ms, signal) =>
          new Promise<void>((resolve) => {
            sleepStarted = true;
            if (signal?.aborted) {
              resolve();
              return;
            }
            signal?.addEventListener("abort", () => resolve(), { once: true });
          }),
      },
    });
    await t.svc.start([PRESS, GUIDE], t.io);
    const pending = t.svc.reply("s1", "bas", t.io);
    await new Promise((r) => setTimeout(r, 0));
    expect(sleepStarted).toBe(true);

    expect(t.svc.cancel("s1", t.io)).toBe(true);
    const r = await pending;
    expect(r).toEqual({ outcome: "cancelled", message: "Durdurdum abi." });
    expect(t.events.map((e) => e.text)).toContain("Durdurdum abi.");
    expect(t.guideCalls).toEqual([]); // ikinci adım hiç çalışmadı
    expect(t.svc.pendingCount()).toBe(0);
  });

  test("tek adımlık press/type zincirinde bekleme yoktur", async () => {
    const t = harness({ settle: { probe: async () => snap(["A"]) } });
    await t.svc.start([PRESS], t.io);
    const r = await t.svc.reply("s1", "bas", t.io);
    expect(r?.outcome).toBe("completed");
    expect(t.probeCount()).toBe(0);

    const t2 = harness({ settle: { probe: async () => snap(["A"]) } });
    await t2.svc.start([TYPE], t2.io);
    const r2 = await t2.svc.reply("s1", "yaz", t2.io);
    expect(r2?.outcome).toBe("completed");
    expect(t2.probeCount()).toBe(0);
  });
});
