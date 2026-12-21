import { describe, expect, test } from "bun:test";
import { validateAction } from "../src/actions";
import { extractPressQuery, extractTaskIntent, extractTypeIntent } from "../src/intent";
import { PressService } from "../src/press";
import { TaskService, isTaskStopCommand, taskPlanMessage, validateTaskStep, validateTaskSteps, type TaskIO, type TaskStep } from "../src/task";
import { TypeService } from "../src/type";
import type { GuideResult } from "../src/guide";
import { post, readSse, startDaemon } from "./helpers";

const DENEME: GuideResult = { found: true, name: "Deneme", role: "entry", x: 40, y: 40, width: 200, height: 32 };
const YENILE: GuideResult = { found: true, name: "Yenile", role: "push button", x: 260, y: 40, width: 100, height: 32 };
const NOTLAR: GuideResult = { found: true, name: "Notlar", role: "text", x: 40, y: 100, width: 240, height: 80 };
const SIL: GuideResult = { found: true, name: "Sil", role: "push button", x: 380, y: 40, width: 80, height: 32 };

type HarnessOpts = {
  pressResult?: { pressed: boolean; reason?: string; changed?: boolean; change?: string };
  typeResult?: { written: boolean; reason?: string; verified?: boolean; actual?: string };
};

function setupTask(opts: HarnessOpts = {}) {
  const targets: Record<string, GuideResult> = {
    Deneme: DENEME,
    Yenile: YENILE,
    Notlar: NOTLAR,
    Sil: SIL,
  };
  const guideCalls: string[] = [];
  const pressCalls: { query: string; target?: { name?: string; role?: string } }[] = [];
  const typeCalls: { query: string; text: string; target?: { name?: string; role?: string }; enter?: boolean }[] = [];
  const marks: { query: string; result: unknown }[] = [];
  const events: { text: string; kind?: string; session?: string | null }[] = [];
  const spoken: string[] = [];

  const lookup = async (query: string): Promise<GuideResult> => {
    guideCalls.push(query);
    return targets[query] ?? { found: false };
  };
  const press = new PressService({
    lookup,
    mark: (query, result) => marks.push({ query, result }),
    press: async (query, target) => {
      pressCalls.push({ query, target });
      const r = opts.pressResult ?? { pressed: true, changed: false };
      return { ok: true, found: true, pressed: r.pressed, reason: r.reason, changed: r.changed, change: r.change, name: target?.name, role: target?.role };
    },
  });
  const type = new TypeService({
    lookup,
    mark: (query, result) => marks.push({ query, result }),
    write: async (query, text, target, enter) => {
      typeCalls.push({ query, text, target, enter });
      const r = opts.typeResult ?? { written: true, verified: true, actual: text };
      if (!r.written) return { ok: true, found: true, written: false, reason: r.reason ?? "no_editable_text", name: target?.name, role: target?.role };
      return {
        ok: true,
        found: true,
        written: true,
        verified: r.verified ?? true,
        actual: r.actual ?? text,
        name: target?.name,
        role: target?.role,
        ...(enter ? { enter: { pressed: true, action: "activate" } } : {}),
      };
    },
  });
  const svc = new TaskService({
    guide: async (query) => {
      guideCalls.push(query);
      const result = targets[query] ?? { found: false };
      return { result, speech: result.found ? `${result.name} burada abi.` : "Bulamadım abi, ekranda göremiyorum." };
    },
    press,
    type,
  });
  const io = (session: string | null = "s1"): TaskIO => ({
    session,
    step: (text, kind, sid) => events.push({ text, kind, session: sid }),
    speak: (text) => spoken.push(text),
  });
  return { svc, press, type, guideCalls, pressCalls, typeCalls, marks, events, spoken, io, targets };
}

describe("run_task — doğrulama, plan ve niyet", () => {
  const step = (action: string, query: string, extra: Record<string, unknown> = {}) => ({ action, query, ...extra });

  test("validateAction run_task 1..5 geçerli adımı kabul eder; 6 adımı, boşu ve geçersiz adımı reddeder", () => {
    const valid = validateAction({
      action: "run_task",
      steps: [
        { action: "type_element", query: "  Deneme  ", text: "kediler" },
        { action: "press_element", query: "  Yenile  " },
        { action: "guide_element", query: "Notlar" },
      ],
    });
    expect(valid).toEqual({
      action: "run_task",
      steps: [
        { action: "type_element", query: "Deneme", text: "kediler" },
        { action: "press_element", query: "Yenile" },
        { action: "guide_element", query: "Notlar" },
      ],
    });
    expect(validateAction({ action: "run_task", steps: [] })).toBeNull();
    expect(validateAction({ action: "run_task", steps: "yok" })).toBeNull();
    expect(validateAction({ action: "run_task", steps: [step("run_task", "x")] })).toBeNull();
    expect(validateAction({ action: "run_task", steps: [step("press_element", "Yenile"), { action: "type_element", query: "Deneme", text: "" }] })).toBeNull();
    expect(validateAction({ action: "run_task", steps: [step("guide_element", "   ")] })).toBeNull();
    const five = Array.from({ length: 5 }, () => step("guide_element", "Deneme"));
    expect(validateAction({ action: "run_task", steps: five })).not.toBeNull();
    const six = Array.from({ length: 6 }, () => step("guide_element", "Deneme"));
    expect(validateAction({ action: "run_task", steps: six })).toBeNull();
    expect(validateTaskSteps(six)).toBeNull();
    expect(validateTaskStep({ action: "type_element", query: "Deneme", text: "kediler", enter: true })).toEqual({
      action: "type_element",
      query: "Deneme",
      text: "kediler",
      enter: true,
    });
    expect(validateTaskStep({ action: "type_element", query: "Deneme", text: "kediler", enter: "evet" })).toEqual({
      action: "type_element",
      query: "Deneme",
      text: "kediler",
    });
  });

  test("plan 'N adım abi: 1) ... 2) ...' biçiminde söylenir", () => {
    const steps: TaskStep[] = [
      { action: "type_element", query: "Deneme", text: "kediler" },
      { action: "press_element", query: "Yenile" },
    ];
    expect(taskPlanMessage(steps)).toBe('2 adım abi: 1) Deneme alanına "kediler" yaz 2) Yenile düğmesine bas');
  });

  test("birleşik cümle zincir üretir; tek adımlık cümleler zincire sokulmaz", () => {
    expect(extractTaskIntent("Arama kutusuna kediler yaz ve enter'a bas")).toEqual({
      steps: [
        { action: "type_element", query: "Arama", text: "kediler" },
        { action: "press_element", query: "enter" },
      ],
    });
    expect(extractTaskIntent("Deneme alanına kediler yaz ve Yenile düğmesine bas")).toEqual({
      steps: [
        { action: "type_element", query: "Deneme", text: "kediler" },
        { action: "press_element", query: "Yenile" },
      ],
    });
    expect(extractTaskIntent("Close Tab nerede ve Yenile düğmesine bas")).toEqual({
      steps: [
        { action: "guide_element", query: "Close Tab" },
        { action: "press_element", query: "Yenile" },
      ],
    });
    expect(extractTaskIntent("Deneme alanına kediler yaz")).toBeNull();
    expect(extractTaskIntent("Yenile düğmesine bas")).toBeNull();
    expect(extractTaskIntent("Close Tab nerede")).toBeNull();
    // Metnin içindeki "ve" bağlaç sanılmaz; tek type_element olarak kalır.
    expect(extractTaskIntent("Notlar alanına merhaba ve hoş geldin yaz")).toBeNull();
    expect(extractTypeIntent("Notlar alanına merhaba ve hoş geldin yaz")).toEqual({
      query: "Notlar",
      text: "merhaba ve hoş geldin",
      enter: false,
    });
    expect(extractPressQuery("Yenile düğmesine bas")).toBe("Yenile");
  });

  test("dur/iptal/Esc komutları tanınır", () => {
    for (const w of ["dur", "Dur.", "iptal", "İptal!", "Esc", "ESC", "escape"]) {
      expect(isTaskStopCommand(w)).toBe(true);
    }
    for (const w of ["durdurma", "bugün hava nasıl", "evet", ""]) {
      expect(isTaskStopCommand(w)).toBe(false);
    }
  });
});

describe("run_task — sıralı akış, onay bekleme ve durdurma (mock)", () => {
  test("3 adım sırayla çalışır; press/type onayı olmadan çalışmaz; her adım sohbet + sesli bildirilir", async () => {
    const t = setupTask();
    const steps: TaskStep[] = [
      { action: "guide_element", query: "Deneme" },
      { action: "press_element", query: "Yenile" },
      { action: "type_element", query: "Notlar", text: "kediler" },
    ];
    const first = await t.svc.start(steps, t.io());
    expect(first.outcome).toBe("awaiting");
    expect(t.events[0].text).toBe('3 adım abi: 1) Deneme nerede 2) Yenile düğmesine bas 3) Notlar alanına "kediler" yaz');
    expect(t.events[1].text).toBe("1. adım tamam abi");
    expect(t.events[2]).toMatchObject({ text: "Yenile düğmesine basayım mı abi?", kind: "confirm" });
    expect(t.guideCalls).toEqual(["Deneme", "Yenile"]);
    expect(t.pressCalls).toEqual([]);
    expect(t.typeCalls).toEqual([]);
    expect(t.svc.pendingCount()).toBe(1);
    expect(t.press.pendingCount()).toBe(1);

    const second = await t.svc.reply("s1", "bas", t.io());
    expect(second?.outcome).toBe("awaiting");
    expect(t.pressCalls).toHaveLength(1);
    expect(t.pressCalls[0].query).toBe("Yenile");
    expect(t.typeCalls).toEqual([]); // type onayı henüz yok
    expect(t.events.map((e) => e.text)).toContain("2. adım tamam abi");
    expect(t.events.at(-1)).toMatchObject({ text: "'Notlar' alanındaki içindekini silip 'kediler' yazayım mı abi?", kind: "confirm" });
    expect(t.svc.pendingCount()).toBe(1);
    expect(t.type.pendingCount()).toBe(1);

    const third = await t.svc.reply("s1", "yaz", t.io());
    expect(third?.outcome).toBe("completed");
    expect(t.typeCalls).toHaveLength(1);
    expect(t.typeCalls[0]).toMatchObject({ query: "Notlar", text: "kediler" });
    expect(t.events.map((e) => e.text)).toContain("3. adım tamam abi");
    expect(t.svc.pendingCount()).toBe(0);
    expect(t.press.pendingCount()).toBe(0);
    expect(t.type.pendingCount()).toBe(0);

    const stepDone = t.events.filter((e) => /^\d+\. adım tamam abi$/.test(e.text)).map((e) => e.text);
    expect(stepDone).toEqual(["1. adım tamam abi", "2. adım tamam abi", "3. adım tamam abi"]);
    for (const msg of [
      "1. adım tamam abi",
      "2. adım tamam abi",
      "3. adım tamam abi",
    ]) expect(t.spoken).toContain(msg);
    // Onay tüketildi; tekrar "yaz" zinciri yeniden çalıştırmaz.
    expect(await t.svc.reply("s1", "yaz", t.io())).toBeNull();
    expect(t.typeCalls).toHaveLength(1);
  });

  test("onay beklerken zincir durur: sonraki adım onaydan önce başlamaz", async () => {
    const t = setupTask();
    const r = await t.svc.start(
      [
        { action: "type_element", query: "Deneme", text: "kediler" },
        { action: "guide_element", query: "Yenile" },
      ],
      t.io(),
    );
    expect(r.outcome).toBe("awaiting");
    expect(t.guideCalls).toEqual(["Deneme"]); // yalnızca type adımı lookup'ı; ikinci guide adımı çalışmadı
    expect(t.type.pendingCount()).toBe(1);
    expect(t.svc.pendingCount()).toBe(1);
    const done = await t.svc.reply("s1", "yaz", t.io());
    expect(done?.outcome).toBe("completed");
    expect(t.typeCalls).toHaveLength(1);
    expect(t.guideCalls).toEqual(["Deneme", "Yenile"]);
    expect(t.events.map((e) => e.text)).toContain("1. adım tamam abi");
    expect(t.events.map((e) => e.text)).toContain("2. adım tamam abi");
  });

  test("adım bulunamazsa zincir durur, hangi adımda neden durduğu söylenir; sonraki adımlar çalışmaz", async () => {
    const t = setupTask();
    const r = await t.svc.start(
      [
        { action: "press_element", query: "Olmayan" },
        { action: "guide_element", query: "Deneme" },
      ],
      t.io(),
    );
    expect(r.outcome).toBe("failed");
    expect(r.message).toBe("1. adımda durdum abi: Bulamadım abi.");
    expect(t.events.at(-1)?.text).toBe("1. adımda durdum abi: Bulamadım abi.");
    expect(t.guideCalls).toEqual(["Olmayan"]); // sonraki adıma geçilmedi
    expect(t.pressCalls).toEqual([]);
    expect(t.svc.pendingCount()).toBe(0);
  });

  test("guide adımı bulunamazsa veya tooBroad ise zincir durur", async () => {
    const t = setupTask();
    const miss = await t.svc.start(
      [
        { action: "guide_element", query: "Olmayan" },
        { action: "press_element", query: "Yenile" },
      ],
      t.io(),
    );
    expect(miss.outcome).toBe("failed");
    expect(miss.message).toContain("1. adımda durdum abi:");
    expect(t.pressCalls).toEqual([]);
    expect(t.svc.pendingCount()).toBe(0);

    const broad = new TaskService({
      guide: async () => ({
        result: { found: true, name: "Pencere", role: "window", x: 0, y: 0, width: 2000, height: 1000, tooBroad: true },
        speech: "Pencere penceresini buldum ama düğmeyi göremiyorum.",
      }),
    });
    const events: string[] = [];
    const r = await broad.start([{ action: "guide_element", query: "Pencere" }], {
      session: "s1",
      step: (text) => events.push(text),
    });
    expect(r.outcome).toBe("failed");
    expect(r.message).toContain("1. adımda durdum abi:");
    expect(events.at(-1)).toBe(r.message);
  });

  test("onaylanan press/type gerçekte basılamadı/yazılamadıysa zincir durur; sonraki adım çalışmaz", async () => {
    const pressFail = setupTask({ pressResult: { pressed: false, reason: "no_action" } });
    await pressFail.svc.start(
      [
        { action: "press_element", query: "Yenile" },
        { action: "guide_element", query: "Deneme" },
      ],
      pressFail.io(),
    );
    const r1 = await pressFail.svc.reply("s1", "bas", pressFail.io());
    expect(r1?.outcome).toBe("failed");
    expect(r1?.message).toBe("1. adımda durdum abi: Bu düğmeye basamıyorum abi.");
    expect(pressFail.guideCalls).toEqual(["Yenile"]); // ikinci adım çalışmadı
    expect(pressFail.svc.pendingCount()).toBe(0);

    const typeFail = setupTask({ typeResult: { written: false, reason: "no_editable_text" } });
    await typeFail.svc.start(
      [
        { action: "type_element", query: "Deneme", text: "kediler" },
        { action: "guide_element", query: "Yenile" },
      ],
      typeFail.io(),
    );
    const r2 = await typeFail.svc.reply("s1", "yaz", typeFail.io());
    expect(r2?.outcome).toBe("failed");
    expect(r2?.message).toBe("1. adımda durdum abi: Bu alana yazamıyorum abi.");
    expect(typeFail.guideCalls).toEqual(["Deneme"]); // ikinci adım çalışmadı
  });

  test("adım onayı reddedilirse zincir durur; 'yok' tek başına zinciri iptal mesajıyla kapatmaz", async () => {
    const t = setupTask();
    await t.svc.start(
      [
        { action: "press_element", query: "Sil" },
        { action: "guide_element", query: "Deneme" },
      ],
      t.io(),
    );
    const r = await t.svc.reply("s1", "vazgeç", t.io());
    expect(r?.outcome).toBe("failed");
    expect(r?.message).toContain("1. adımda durdum abi:");
    expect(t.pressCalls).toEqual([]);
    expect(t.guideCalls).toEqual(["Sil"]); // ikinci adım çalışmadı
    expect(t.svc.pendingCount()).toBe(0);
  });

  test("dur / iptal / Esc: bekleyen onay + zincir iptal, 'Durdurdum abi.'; sonraki adım çalışmaz", async () => {
    for (const word of ["dur", "iptal", "Esc"]) {
      const t = setupTask();
      await t.svc.start(
        [
          { action: "press_element", query: "Yenile" },
          { action: "guide_element", query: "Deneme" },
        ],
        t.io(),
      );
      expect(t.svc.pendingCount()).toBe(1);
      const r = await t.svc.reply("s1", word, t.io());
      expect(r).toEqual({ outcome: "cancelled", message: "Durdurdum abi." });
      expect(t.events.at(-1)).toMatchObject({ text: "Durdurdum abi.", kind: "deny" });
      expect(t.spoken.at(-1)).toBe("Durdurdum abi.");
      expect(t.pressCalls).toEqual([]);
      expect(t.guideCalls).toEqual(["Yenile"]); // ikinci adım çalışmadı
      expect(t.press.pendingCount()).toBe(0);
      expect(t.svc.pendingCount()).toBe(0);
      expect(await t.svc.reply("s1", "bas", t.io())).toBeNull();
      expect(t.pressCalls).toEqual([]);
    }
  });

  test("5 adım sınırı: 5 adım çalışır, 6 adım reddedilir ve hiçbir adım çalışmaz", async () => {
    const t = setupTask();
    const five: TaskStep[] = Array.from({ length: 5 }, () => ({ action: "guide_element", query: "Deneme" }));
    const ok = await t.svc.start(five, t.io());
    expect(ok.outcome).toBe("completed");
    expect(t.guideCalls).toHaveLength(5);
    expect(t.events.filter((e) => /^\d+\. adım tamam abi$/.test(e.text))).toHaveLength(5);

    const t2 = setupTask();
    const six: TaskStep[] = Array.from({ length: 6 }, () => ({ action: "guide_element", query: "Deneme" }));
    const bad = await t2.svc.start(six, t2.io());
    expect(bad).toEqual({ outcome: "failed", message: "En fazla 5 adım olabilir abi." });
    expect(t2.guideCalls).toEqual([]);
    expect(t2.svc.pendingCount()).toBe(0);
    expect(t2.events).toEqual([{ text: "En fazla 5 adım olabilir abi.", kind: "deny", session: "s1" }]);
  });

  test("tehlikeli etiket onayı aynen geçerli: 'Sil' için 'emin misin?' sorulur, onaysız basılmaz", async () => {
    const t = setupTask();
    const r = await t.svc.start([{ action: "press_element", query: "Sil" }], t.io());
    expect(r.outcome).toBe("awaiting");
    expect(r.message).toBe("'Sil' düğmesine basayım mı abi, emin misin?");
    expect(t.events.at(-1)).toMatchObject({ text: "'Sil' düğmesine basayım mı abi, emin misin?", kind: "confirm" });
    expect(t.pressCalls).toEqual([]);
    expect(t.marks).toHaveLength(1);
    const done = await t.svc.reply("s1", "bas", t.io());
    expect(done?.outcome).toBe("completed");
    expect(t.pressCalls).toHaveLength(1);
    expect(t.events.map((e) => e.text)).toContain("1. adım tamam abi");
  });
});

async function freePort(): Promise<number> {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
  const port = s.port;
  s.stop(true);
  return port;
}

describe("run_task — daemon API: /task/pending, /task/cancel ve chat zinciri", () => {
  test("birleşik cümle plan + onay sorusu üretir; /task/pending 1; /task/cancel Durdurdum abi. der ve temizler", async () => {
    const port = await freePort();
    const tree = [
      { name: "Deneme", role: "entry", x: 40, y: 40, width: 200, height: 32 },
      { name: "Yenile", role: "push button", x: 260, y: 40, width: 100, height: 32 },
    ];
    const d = await startDaemon({
      port,
      providerPorts: [await freePort(), await freePort(), await freePort()],
      env: {
        YAREN_GUIDE_MOCK_JSON: JSON.stringify(tree),
        YAREN_SCHEDULER: "0",
        YAREN_VOICE_PREWARM: "0",
      },
    });
    try {
      const session = await (await post(d.base, "/sessions", { title: "zincir" })).json();
      const initial = await readSse(
        await post(d.base, "/chat/stream", {
          session: session.session.id,
          text: "Deneme alanına kediler yaz ve Yenile düğmesine bas",
        }),
      );
      const stepTexts = initial.filter((e) => e.ev === "step").map((e) => e.data.text);
      expect(stepTexts).toContain('2 adım abi: 1) Deneme alanına "kediler" yaz 2) Yenile düğmesine bas');
      expect(stepTexts.some((t) => t.includes("'Deneme' alanındaki içindekini silip 'kediler' yazayım mı abi?"))).toBe(true);
      expect(await (await fetch(`${d.base}/task/pending`)).json()).toEqual({ pending: 1 });
      expect(await (await fetch(`${d.base}/type/pending`)).json()).toEqual({ pending: 1 });

      const cancelled = await (await post(d.base, "/task/cancel", { session: session.session.id })).json();
      expect(cancelled).toEqual({ cancelled: true });
      expect(await (await fetch(`${d.base}/task/pending`)).json()).toEqual({ pending: 0 });
      expect(await (await fetch(`${d.base}/type/pending`)).json()).toEqual({ pending: 0 });
      const saved = await (await fetch(`${d.base}/sessions/${session.session.id}`)).json();
      expect(saved.messages.some((m: any) => m.content === "Durdurdum abi.")).toBe(true);

      // Chat üzerinden "dur" da bekleyen zinciri durdurur ve aynı mesajı verir.
      await readSse(
        await post(d.base, "/chat/stream", {
          session: session.session.id,
          text: "Deneme alanına kediler yaz ve Yenile düğmesine bas",
        }),
      );
      expect(await (await fetch(`${d.base}/task/pending`)).json()).toEqual({ pending: 1 });
      const stopEvents = await readSse(
        await post(d.base, "/chat/stream", { session: session.session.id, text: "Esc" }),
      );
      expect(stopEvents.filter((e) => e.ev === "step").map((e) => e.data.text)).toContain("Durdurdum abi.");
      expect(await (await fetch(`${d.base}/task/pending`)).json()).toEqual({ pending: 0 });
    } finally {
      await d.stop();
    }
  }, 30000);
});
