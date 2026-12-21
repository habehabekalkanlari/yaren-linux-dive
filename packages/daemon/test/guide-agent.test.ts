import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAction, validateAction } from "../src/actions";
import {
  guideAgentSpeechText,
  guideSpeechText,
  lookupGuide,
  pressAtspiNode,
  runGuideFlow,
  type GuideResult,
} from "../src/guide";
import {
  PRESS_CONFIRM_TIMEOUT_MS,
  PressService,
  classifyPressReply,
  pressOutcomeMessage,
  pressQuestion,
} from "../src/press";
import { extractGuideQuery, extractPressQuery, isGuideLookupIntent, isPressIntent } from "../src/intent";

const CLOSE_TAB: GuideResult = { found: true, name: "Close Tab", role: "button", x: 735, y: 1, width: 24, height: 24 };

describe("Guide — agent guide_element aracı (mock)", () => {
  test("validateAction guide_element query'yi kırpar; boş/eksik sorguyu reddeder", () => {
    expect(validateAction({ action: "guide_element", query: "  Close Tab  " })).toEqual({
      action: "guide_element",
      query: "Close Tab",
    });
    expect(validateAction({ action: "guide_element", query: "   " })).toBeNull();
    expect(validateAction({ action: "guide_element" })).toBeNull();
    expect(validateAction({ action: "guide_element", query: 42 })).toBeNull();
  });

  test("runAction guide_element mock ctx.guide akışını çağırır, kısa cevabı döndürür", async () => {
    const calls: string[] = [];
    const r = await runAction(
      { action: "guide_element", query: "Close Tab" },
      {
        guide: async (q: string) => {
          calls.push(q);
          return { result: CLOSE_TAB, speech: guideAgentSpeechText(CLOSE_TAB) };
        },
      } as any,
    );
    expect(calls).toEqual(["Close Tab"]);
    expect(r.status).toBe("executed");
    expect(r.message).toBe("Close Tab burada abi.");
    expect(JSON.parse(r.output!)).toMatchObject({ found: true, name: "Close Tab", role: "button" });
  });

  test("runGuideFlow tek akış: lookup mock → sesli metin → konuşma + SSE yayını", async () => {
    const spoken: string[] = [];
    const events: { ev: string; data: unknown }[] = [];
    const r = await runGuideFlow("Close Tab", {
      lookup: async () => CLOSE_TAB,
      speak: (t) => spoken.push(t),
      broadcast: (ev, data) => events.push({ ev, data }),
      speechText: guideAgentSpeechText,
    });
    expect(r.speech).toBe("Close Tab burada abi.");
    expect(spoken).toEqual(["Close Tab burada abi."]);
    expect(events).toEqual([{ ev: "guide", data: { query: "Close Tab", ...CLOSE_TAB } }]);
    expect(guideAgentSpeechText({ found: false })).toBe("Bulamadım abi, ekranda göremiyorum.");
  });

  test("tooBroad/noCoords mevcut sesli metinlerini korur", () => {
    const broad: GuideResult = {
      found: true,
      name: "Yeni sohbet",
      role: "window",
      x: 0,
      y: 0,
      width: 2304,
      height: 1200,
      tooBroad: true,
    };
    const noCoords: GuideResult = {
      found: true,
      name: "Close Tab",
      role: "button",
      x: 0,
      y: 0,
      width: 24,
      height: 24,
      noCoords: true,
    };
    expect(guideAgentSpeechText(broad)).toBe(guideSpeechText(broad));
    expect(guideAgentSpeechText(broad)).toBe("Yeni sohbet penceresini buldum ama düğmeyi göremiyorum.");
    expect(guideAgentSpeechText(noCoords)).toBe(guideSpeechText(noCoords));
    expect(guideAgentSpeechText(noCoords)).toBe("Bulamadım.");
  });

  test("runAction varsayılan akışı mock ağaçla bulur ve bulunamayınca kısa cevap verir", async () => {
    const old = process.env.YAREN_GUIDE_MOCK_JSON;
    process.env.YAREN_GUIDE_MOCK_JSON = JSON.stringify([
      { name: "Close Tab", role: "button", x: 735, y: 1, width: 24, height: 24 },
    ]);
    try {
      const found = await runAction({ action: "guide_element", query: "Close Tab" }, {} as any);
      expect(found.status).toBe("executed");
      expect(found.message).toBe("Close Tab burada abi.");
      const miss = await runAction({ action: "guide_element", query: "olmayan düğme" }, {} as any);
      expect(miss.status).toBe("executed");
      expect(miss.message).toBe("Bulamadım abi, ekranda göremiyorum.");
    } finally {
      if (old === undefined) delete process.env.YAREN_GUIDE_MOCK_JSON;
      else process.env.YAREN_GUIDE_MOCK_JSON = old;
    }
  });
});

/* ---- press_element: mock AT-SPI (fake helper) ---- */
const FAKE_ATSPI_HELPER = `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const log = process.env.FAKE_PRESS_LOG;
const mode = process.env.FAKE_PRESS_MODE || "ok";
const di = args.indexOf("--");
const query = di >= 0 ? args[di + 1] : "";
const ni = args.indexOf("--name");
const name = ni >= 0 ? args[ni + 1] : "";
const ri = args.indexOf("--role");
const role = ri >= 0 ? args[ri + 1] : "";
const record = (extra) => { if (log) appendFileSync(log, JSON.stringify({ args, query, name, role, ...extra }) + "\\n"); };
if (mode === "no_action") {
  record({ doAction: null });
  console.log(JSON.stringify({ ok: true, found: true, name, role, pressed: false, reason: "no_action" }));
} else if (mode === "not_found") {
  record({ doAction: null });
  console.log(JSON.stringify({ ok: true, found: false, pressed: false, reason: "not_found" }));
} else if (mode === "checked") {
  record({ doAction: "press" });
  console.log(JSON.stringify({ ok: true, found: true, name, role, pressed: true, action: "press", changed: true, change: "checked" }));
} else {
  record({ doAction: "press" });
  console.log(JSON.stringify({ ok: true, found: true, name, role, pressed: true, action: "press", changed: false }));
}
`;

const PRESS_TREE = [
  { name: "Yeni sohbet", role: "push button", x: 150, y: 60, width: 120, height: 32 },
  { name: "Sil", role: "push button", x: 10, y: 10, width: 60, height: 30 },
  { name: "Notlar", role: "entry", x: 200, y: 200, width: 180, height: 28 },
  { name: "Şifre", role: "password text", x: 100, y: 100, width: 200, height: 32 },
];

function setupPress(opts: { mode?: string; timeoutMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "yaren-press-"));
  const helper = join(dir, "fake-atspi.mjs");
  const log = join(dir, "call.log");
  writeFileSync(helper, FAKE_ATSPI_HELPER);
  const env: Record<string, string> = {
    YAREN_GUIDE_MOCK_JSON: JSON.stringify(PRESS_TREE),
    FAKE_PRESS_LOG: log,
    FAKE_PRESS_MODE: opts.mode ?? "ok",
  };
  const marks: { q: string; result: unknown }[] = [];
  const expired: { session: string | null; query: string; name: string; role: string }[] = [];
  const svc = new PressService({
    lookup: (q) => lookupGuide(q, { env }),
    mark: (q, result) => marks.push({ q, result }),
    press: (q, target) => pressAtspiNode(q, { target, helperPath: helper, python: process.execPath, env }),
    onExpire: (info) => expired.push(info),
    timeoutMs: opts.timeoutMs ?? PRESS_CONFIRM_TIMEOUT_MS,
  });
  const readLog = () =>
    existsSync(log)
      ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return { svc, dir, helper, log, env, marks, expired, readLog, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("press_element — onay ve mock AT-SPI DoAction", () => {
  test("validateAction press_element query'yi kırpar; boş/eksik sorguyu reddeder", () => {
    expect(validateAction({ action: "press_element", query: "  Yeni sohbet  " })).toEqual({
      action: "press_element",
      query: "Yeni sohbet",
    });
    expect(validateAction({ action: "press_element", query: "   " })).toBeNull();
    expect(validateAction({ action: "press_element" })).toBeNull();
  });

  test("onay olmadan basılmaz; overlay işaretlenir; 'bas' sonrası DoAction çağrılır", async () => {
    const t = setupPress();
    try {
      const req = await t.svc.request("Yeni sohbet", "s1");
      expect(req).toMatchObject({ status: "awaiting", message: "Yeni sohbet düğmesine basayım mı abi?" });
      expect(t.marks).toHaveLength(1);
      expect(t.marks[0].result).toMatchObject({ found: true, name: "Yeni sohbet", role: "push button" });
      expect(t.svc.pendingCount()).toBe(1);
      expect(t.readLog()).toEqual([]); // onaydan önce DoAction YOK

      const reply = await t.svc.reply("s1", "bas");
      expect(reply?.outcome).toBe("approved");
      expect(reply?.message).toBe("Bastım abi.");
      const calls = t.readLog();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ query: "Yeni sohbet", name: "Yeni sohbet", role: "push button", doAction: "press" });
      expect(calls[0].args).toContain("--press");
      expect(t.svc.pendingCount()).toBe(0);
      // Onay tüketildi: ikinci 'bas' yeniden basmaz.
      expect(await t.svc.reply("s1", "bas")).toBeNull();
      expect(t.readLog()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });

  test("'evet' ve 'onayla' da onaylar; check box işaretlenince durum kısaca söylenir", async () => {
    const t = setupPress({ mode: "checked" });
    try {
      for (const word of ["evet", "onayla"]) {
        const req = await t.svc.request("Yeni sohbet", `s-${word}`);
        expect(req.status).toBe("awaiting");
        const reply = await t.svc.reply(`s-${word}`, word);
        expect(reply?.outcome).toBe("approved");
        expect(reply?.message).toBe("Yeni sohbet işaretlendi abi.");
      }
      expect(t.readLog()).toHaveLength(2);
    } finally {
      t.cleanup();
    }
  });

  test("'yok', 'vazgeç' ve 'Esc' iptal eder; DoAction çağrılmaz", async () => {
    const t = setupPress();
    try {
      for (const word of ["yok", "vazgeç", "Esc"]) {
        const req = await t.svc.request("Yeni sohbet", "s1");
        expect(req.status).toBe("awaiting");
        const reply = await t.svc.reply("s1", word);
        expect(reply?.outcome).toBe("denied");
        expect(reply?.message).toBe("Tamam abi, basmadım.");
        expect(t.svc.pendingCount()).toBe(0);
      }
      expect(t.readLog()).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  test("zaman aşımı (30 sn) onayı kendiliğinden iptal eder; basılmaz", async () => {
    expect(PRESS_CONFIRM_TIMEOUT_MS).toBe(30_000);
    const t = setupPress({ timeoutMs: 40 });
    try {
      const req = await t.svc.request("Yeni sohbet", "s1");
      expect(req.status).toBe("awaiting");
      await Bun.sleep(110);
      expect(t.svc.pendingCount()).toBe(0);
      expect(t.expired).toEqual([{ session: "s1", query: "Yeni sohbet", name: "Yeni sohbet", role: "push button" }]);
      expect(await t.svc.reply("s1", "bas")).toBeNull();
      expect(t.readLog()).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  test("ilgisiz mesaj bekleyen onayı tüketmez; sonraki 'evet' basar", async () => {
    const t = setupPress();
    try {
      await t.svc.request("Yeni sohbet", "s1");
      expect(await t.svc.reply("s1", "bugün hava nasıl")).toBeNull();
      expect(t.svc.pendingCount()).toBe(1);
      expect(t.readLog()).toEqual([]);
      const reply = await t.svc.reply("s1", "evet");
      expect(reply?.outcome).toBe("approved");
      expect(t.readLog()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });

  test("şifre alanına asla basılmaz", async () => {
    let pressCalls = 0;
    const svc = new PressService({
      lookup: async () => ({ found: true, name: "Şifre", role: "password text", x: 1, y: 2, width: 10, height: 10 }),
      mark: () => {},
      press: async () => {
        pressCalls++;
        return { ok: true, pressed: true, changed: false };
      },
    });
    const r = await svc.request("Şifre", "s1");
    expect(r).toEqual({ status: "not_pressable", message: "Bu düğmeye basamıyorum abi." });
    expect(svc.pendingCount()).toBe(0);
    expect(pressCalls).toBe(0);
  });

  test("şifre alanı Guide ağacında yok sayılır; entry gibi basılamaz role basılmaz", async () => {
    const t = setupPress();
    try {
      const pwd = await t.svc.request("Şifre", "s1");
      expect(pwd).toEqual({ status: "not_found", message: "Bulamadım abi." });
      const entry = await t.svc.request("Notlar", "s2");
      expect(entry).toEqual({ status: "not_pressable", message: "Bu düğmeye basamıyorum abi." });
      expect(t.svc.pendingCount()).toBe(0);
      expect(t.readLog()).toEqual([]);
      expect(t.marks).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  test("bulunamayan öğede 'Bulamadım abi.'; basılmaz", async () => {
    const t = setupPress();
    try {
      const r = await t.svc.request("olmayan düğme", "s1");
      expect(r).toEqual({ status: "not_found", message: "Bulamadım abi." });
      expect(t.svc.pendingCount()).toBe(0);
      expect(t.readLog()).toEqual([]);
      expect(t.marks).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  test("aksiyonsuz öğede 'Bu düğmeye basamıyorum abi.'; DoAction yapılmaz", async () => {
    const t = setupPress({ mode: "no_action" });
    try {
      await t.svc.request("Yeni sohbet", "s1");
      const reply = await t.svc.reply("s1", "bas");
      expect(reply?.outcome).toBe("approved");
      expect(reply?.press).toMatchObject({ pressed: false, reason: "no_action" });
      expect(reply?.message).toBe("Bu düğmeye basamıyorum abi.");
      const calls = t.readLog();
      expect(calls).toHaveLength(1);
      expect(calls[0].doAction).toBeNull();
    } finally {
      t.cleanup();
    }
  });

  test("tehlikeli etiketlerde onay sorusu etiketi aynen söyler", async () => {
    expect(pressQuestion("Yeni sohbet")).toBe("Yeni sohbet düğmesine basayım mı abi?");
    expect(pressQuestion("Sil")).toBe("'Sil' düğmesine basayım mı abi, emin misin?");
    expect(pressQuestion("Kaldır")).toBe("'Kaldır' düğmesine basayım mı abi, emin misin?");
    expect(pressQuestion("Kapat")).toBe("'Kapat' düğmesine basayım mı abi, emin misin?");
    expect(pressQuestion("Çıkış")).toBe("'Çıkış' düğmesine basayım mı abi, emin misin?");
    expect(pressQuestion("Gönder")).toBe("'Gönder' düğmesine basayım mı abi, emin misin?");
    expect(pressQuestion("Satın Al")).toBe("'Satın Al' düğmesine basayım mı abi, emin misin?");
    const t = setupPress();
    try {
      const r = await t.svc.request("Sil", "s1");
      expect(r).toMatchObject({ status: "awaiting", message: "'Sil' düğmesine basayım mı abi, emin misin?" });
    } finally {
      t.cleanup();
    }
  });

  test("pressOutcomeMessage: değişiklik yoksa 'Bastım abi.', pencere açıldıysa kısa söyler", () => {
    expect(pressOutcomeMessage("Yenile", { ok: true, pressed: true, changed: false })).toBe("Bastım abi.");
    expect(pressOutcomeMessage("Yenile", { ok: true, pressed: true, changed: true, change: "window_opened" })).toBe("Pencere açıldı abi.");
    expect(pressOutcomeMessage("Yenile", { ok: true, pressed: true, changed: true, change: "window_closed" })).toBe("Pencere kapandı abi.");
    expect(pressOutcomeMessage("Ayarlar", { ok: true, pressed: false, reason: "no_action" })).toBe("Bu düğmeye basamıyorum abi.");
  });

  test("runAction press_element: onay sorusunu sohbete + sesli verir, proposed döner", async () => {
    const steps: { text: string; kind?: string }[] = [];
    const spoken: string[] = [];
    const r = await runAction(
      { action: "press_element", query: "Yeni sohbet" },
      {
        session: "s1",
        step: (text: string, kind?: string) => steps.push({ text, kind }),
        speak: (text: string) => spoken.push(text),
        press: {
          request: async () => ({ status: "awaiting", message: "Yeni sohbet düğmesine basayım mı abi?", output: "{\"awaiting_confirmation\":true}" }),
          reply: async () => null,
        },
      } as any,
    );
    expect(r.status).toBe("proposed");
    expect(r.message).toBe("Yeni sohbet düğmesine basayım mı abi?");
    expect(steps).toEqual([{ text: "Yeni sohbet düğmesine basayım mı abi?", kind: "confirm" }]);
    expect(spoken).toEqual(["Yeni sohbet düğmesine basayım mı abi?"]);
  });
});

describe("press_element — niyet tanıma", () => {
  test("'X'e bas', 'X düğmesine bas', 'X'i aç', 'X'e tıkla' press_element tetikler", () => {
    expect(extractPressQuery("Yeni sohbet'e bas")).toBe("Yeni sohbet");
    expect(extractPressQuery("Yeni sohbet'e bas abi")).toBe("Yeni sohbet");
    expect(extractPressQuery("Yenile düğmesine bas")).toBe("Yenile");
    expect(extractPressQuery("Sil düğmesine bas")).toBe("Sil");
    expect(extractPressQuery("Ayarlar'ı aç")).toBe("Ayarlar");
    expect(extractPressQuery("Close Tab'a tıkla")).toBe("Close Tab");
    expect(isPressIntent("Yenile'ye bas")).toBe(true);
    expect(isPressIntent("Yeni sohbet'e bas")).toBe(true);
  });

  test("'X nerede' sadece Guide kalır; press_element tetiklemez", () => {
    expect(extractPressQuery("Yeni sohbet nerede")).toBeNull();
    expect(extractPressQuery("Close Tab nerede abi")).toBeNull();
    expect(isPressIntent("Yeni sohbet nerede")).toBe(false);
    expect(extractGuideQuery("Yeni sohbet nerede")).toBe("Yeni sohbet");
    expect(isGuideLookupIntent("Yeni sohbet nerede")).toBe(true);
  });

  test("onay/iptal yanıt sınıflandırması", () => {
    for (const w of ["bas", "evet", "onayla"]) expect(classifyPressReply(w)).toBe("approve");
    for (const w of ["yok", "vazgeç", "Esc"]) expect(classifyPressReply(w)).toBe("deny");
    expect(classifyPressReply("bugün hava nasıl")).not.toBe("approve");
    expect(classifyPressReply("bugün hava nasıl")).not.toBe("deny");
  });
});

describe("Guide — niyet tanıma (guide_element tetikleme)", () => {
  test("ekrandaki öğe soruları tetikler ve öğe adını çıkarır", () => {
    expect(extractGuideQuery("Close Tab nerede")).toBe("Close Tab");
    expect(extractGuideQuery("Close Tab nerede abi")).toBe("Close Tab");
    expect(extractGuideQuery("Close Tab'ı göster")).toBe("Close Tab");
    expect(extractGuideQuery("Yeni sohbet nerede abi")).toBe("Yeni sohbet");
    expect(extractGuideQuery("Ayarlar'ı göster")).toBe("Ayarlar");
    expect(isGuideLookupIntent("Close Tab nerede")).toBe(true);
    expect(isGuideLookupIntent("Yeni sohbet nerede")).toBe(true);
  });

  test("'nerede' geçen her cümle tetiklemez: ekran dışı sorular null döner", () => {
    expect(extractGuideQuery("ev nerede")).toBeNull();
    expect(extractGuideQuery("Ev nerede abi")).toBeNull();
    expect(extractGuideQuery("hava durumu nerede")).toBeNull();
    expect(extractGuideQuery("bugün nereye gidelim")).toBeNull();
    expect(extractGuideQuery("resim göster")).toBeNull();
    expect(isGuideLookupIntent("ev nerede")).toBe(false);
    expect(isGuideLookupIntent("hava durumu nerede")).toBe(false);
  });
});
