import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAction, validateAction } from "../src/actions";
import { lookupGuide, typeAtspiNode } from "../src/guide";
import {
  TYPE_CONFIRM_TIMEOUT_MS,
  TypeService,
  classifyTypeReply,
  typeOutcomeMessage,
  typeQuestion,
} from "../src/type";
import { extractGuideQuery, extractPressQuery, extractTypeIntent, isTypeIntent } from "../src/intent";

/* ---- type_element: mock AT-SPI (fake helper) ---- */
const FAKE_TYPE_HELPER = `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const mode = process.env.FAKE_TYPE_MODE || "ok";
const log = process.env.FAKE_TYPE_LOG;
const di = args.indexOf("--");
const query = di >= 0 ? args[di + 1] : "";
const ti = args.indexOf("--text");
const text = ti >= 0 ? args[ti + 1] : "";
const ni = args.indexOf("--name");
const name = ni >= 0 ? args[ni + 1] : "";
const ri = args.indexOf("--role");
const role = ri >= 0 ? args[ri + 1] : "";
const enterRequested = args.includes("--enter");
const record = (extra) => {
  if (log) appendFileSync(log, JSON.stringify({ args, query, text, name, role, enterRequested, ...extra }) + "\\n");
};
if (mode === "not_found") {
  record({ setTextContents: null });
  console.log(JSON.stringify({ ok: true, found: false, written: false, reason: "not_found" }));
} else if (mode === "no_editable_text") {
  record({ setTextContents: null });
  console.log(JSON.stringify({ ok: true, found: true, name, role, written: false, reason: "no_editable_text" }));
} else if (mode === "set_failed") {
  record({ setTextContents: "failed" });
  console.log(JSON.stringify({ ok: true, found: true, name, role, written: false, reason: "set_failed" }));
} else if (mode === "unverified") {
  record({ setTextContents: text, enter: null });
  console.log(JSON.stringify({ ok: true, found: true, name, role, written: true, verified: false }));
} else if (mode === "mismatch") {
  const actual = process.env.FAKE_TYPE_ACTUAL || "kediler!";
  record({ setTextContents: text, actual, enter: null });
  console.log(JSON.stringify({ ok: true, found: true, name, role, written: true, verified: true, actual }));
} else if (mode === "enter_no_action") {
  record({ setTextContents: text, enter: enterRequested ? "none" : null });
  const out = { ok: true, found: true, name, role, written: true, verified: true, actual: text };
  if (enterRequested) out.enter = { pressed: false, reason: "no_action" };
  console.log(JSON.stringify(out));
} else {
  record({ setTextContents: text, enter: enterRequested ? "activate" : null });
  const out = { ok: true, found: true, name, role, written: true, verified: true, actual: text };
  if (enterRequested) out.enter = { pressed: true, action: "activate" };
  console.log(JSON.stringify(out));
}
`;

const TYPE_TREE = [
  { name: "Arama", role: "entry", x: 20, y: 20, width: 200, height: 32 },
  { name: "Notlar", role: "text", x: 40, y: 80, width: 200, height: 64 },
  { name: "Akıl yürütme modu", role: "combo box", x: 80, y: 120, width: 100, height: 30 },
  { name: "Yeni sohbet", role: "push button", x: 150, y: 160, width: 120, height: 32 },
  { name: "Şifre", role: "password text", x: 100, y: 100, width: 200, height: 32 },
];

function setupType(opts: { mode?: string; timeoutMs?: number; actual?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "yaren-type-"));
  const helper = join(dir, "fake-atspi-type.mjs");
  const log = join(dir, "call.log");
  writeFileSync(helper, FAKE_TYPE_HELPER);
  const env: Record<string, string> = {
    YAREN_GUIDE_MOCK_JSON: JSON.stringify(TYPE_TREE),
    FAKE_TYPE_LOG: log,
    FAKE_TYPE_MODE: opts.mode ?? "ok",
  };
  if (opts.actual !== undefined) env.FAKE_TYPE_ACTUAL = opts.actual;
  const marks: { q: string; result: unknown }[] = [];
  const expired: { session: string | null; query: string; name: string; role: string; text: string; enter: boolean }[] = [];
  const svc = new TypeService({
    lookup: (q) => lookupGuide(q, { env }),
    mark: (q, result) => marks.push({ q, result }),
    write: (q, text, target, enter) =>
      typeAtspiNode(q, text, { target, enter, helperPath: helper, python: process.execPath, env }),
    onExpire: (info) => expired.push(info),
    timeoutMs: opts.timeoutMs ?? TYPE_CONFIRM_TIMEOUT_MS,
  });
  const readLog = () =>
    existsSync(log)
      ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return { svc, dir, helper, log, env, marks, expired, readLog, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("type_element — onay ve mock AT-SPI EditableText", () => {
  test("validateAction type_element: query kırpar, metni korur, enter yalnızca true ise eklenir; boşu reddeder", () => {
    expect(validateAction({ action: "type_element", query: "  Arama  ", text: "kediler" })).toEqual({
      action: "type_element",
      query: "Arama",
      text: "kediler",
    });
    expect(validateAction({ action: "type_element", query: "Arama", text: "kediler", enter: true })).toEqual({
      action: "type_element",
      query: "Arama",
      text: "kediler",
      enter: true,
    });
    expect(validateAction({ action: "type_element", query: "Arama", text: "kediler", enter: "evet" })).toEqual({
      action: "type_element",
      query: "Arama",
      text: "kediler",
    });
    expect(validateAction({ action: "type_element", query: "   ", text: "kediler" })).toBeNull();
    expect(validateAction({ action: "type_element", text: "kediler" })).toBeNull();
    expect(validateAction({ action: "type_element", query: "Arama", text: "" })).toBeNull();
    expect(validateAction({ action: "type_element", query: "Arama", text: 42 })).toBeNull();
    expect(validateAction({ action: "type_element", query: "Arama", text: "x".repeat(5001) })).toBeNull();
  });

  test("onay olmadan yazılmaz; overlay işaretlenir; 'yaz' sonrası SetTextContents bir kez çağrılır", async () => {
    const t = setupType();
    try {
      const req = await t.svc.request("Arama", "kediler", false, "s1");
      expect(req).toMatchObject({
        status: "awaiting",
        message: "'Arama' alanındaki içindekini silip 'kediler' yazayım mı abi?",
      });
      expect(t.marks).toHaveLength(1);
      expect(t.marks[0].result).toMatchObject({ found: true, name: "Arama", role: "entry" });
      expect(t.svc.pendingCount()).toBe(1);
      expect(t.readLog()).toEqual([]); // onaydan önce yazma YOK

      const reply = await t.svc.reply("s1", "yaz");
      expect(reply?.outcome).toBe("approved");
      expect(reply?.message).toBe("Yazdım abi.");
      expect(reply?.type).toMatchObject({ written: true, verified: true, actual: "kediler" });
      const calls = t.readLog();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        query: "Arama",
        text: "kediler",
        name: "Arama",
        role: "entry",
        enterRequested: false,
        setTextContents: "kediler",
        enter: null,
      });
      expect(calls[0].args).toContain("--type");
      expect(calls[0].args).toContain("--text");
      expect(calls[0].args).not.toContain("--enter");
      expect(t.svc.pendingCount()).toBe(0);
      // Onay tüketildi: ikinci 'yaz' yeniden yazmaz.
      expect(await t.svc.reply("s1", "yaz")).toBeNull();
      expect(t.readLog()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });

  test("'evet' ve 'onayla' da onaylar; text ve combo box rolleri yazılabilir", async () => {
    const t = setupType();
    try {
      for (const [word, query] of [
        ["evet", "Notlar"],
        ["onayla", "Akıl yürütme modu"],
      ] as const) {
        const req = await t.svc.request(query, "deneme", false, `s-${word}`);
        expect(req.status).toBe("awaiting");
        const reply = await t.svc.reply(`s-${word}`, word);
        expect(reply?.outcome).toBe("approved");
        expect(reply?.message).toBe("Yazdım abi.");
      }
      expect(t.readLog()).toHaveLength(2);
      expect(t.readLog().map((c) => c.role)).toEqual(["text", "combo box"]);
    } finally {
      t.cleanup();
    }
  });

  test("'yok', 'vazgeç' ve 'Esc' iptal eder; hiç yazılmaz", async () => {
    const t = setupType();
    try {
      for (const word of ["yok", "vazgeç", "Esc"]) {
        const req = await t.svc.request("Arama", "kediler", false, "s1");
        expect(req.status).toBe("awaiting");
        const reply = await t.svc.reply("s1", word);
        expect(reply?.outcome).toBe("denied");
        expect(reply?.message).toBe("Tamam abi, yazmadım.");
        expect(t.svc.pendingCount()).toBe(0);
      }
      expect(t.readLog()).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  test("zaman aşımı (30 sn) onayı kendiliğinden iptal eder; yazılmaz", async () => {
    expect(TYPE_CONFIRM_TIMEOUT_MS).toBe(30_000);
    const t = setupType({ timeoutMs: 40 });
    try {
      const req = await t.svc.request("Arama", "kediler", true, "s1");
      expect(req.status).toBe("awaiting");
      await Bun.sleep(110);
      expect(t.svc.pendingCount()).toBe(0);
      expect(t.expired).toEqual([
        { session: "s1", query: "Arama", name: "Arama", role: "entry", text: "kediler", enter: true },
      ]);
      expect(await t.svc.reply("s1", "yaz")).toBeNull();
      expect(t.readLog()).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  test("ilgisiz mesaj bekleyen onayı tüketmez; sonraki 'yaz' yazar", async () => {
    const t = setupType();
    try {
      await t.svc.request("Arama", "kediler", false, "s1");
      expect(await t.svc.reply("s1", "bugün hava nasıl")).toBeNull();
      expect(t.svc.pendingCount()).toBe(1);
      expect(t.readLog()).toEqual([]);
      const reply = await t.svc.reply("s1", "yaz");
      expect(reply?.outcome).toBe("approved");
      expect(t.readLog()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });

  test("şifre alanına asla yazılmaz, işaretlenmez, okunmaz; Guide ağacında da yok sayılır", async () => {
    const marked: unknown[] = [];
    let writes = 0;
    const svc = new TypeService({
      lookup: async () => ({ found: true, name: "Şifre", role: "password text", x: 1, y: 2, width: 10, height: 10 }),
      mark: (q, r) => marked.push({ q, r }),
      write: async () => {
        writes++;
        return { ok: true, written: true, verified: true, actual: "x" };
      },
    });
    const direct = await svc.request("Şifre", "gizli", false, "s1");
    expect(direct).toEqual({ status: "not_writable", message: "Bu alana yazamıyorum abi." });
    expect(marked).toEqual([]);
    expect(writes).toBe(0);
    expect(svc.pendingCount()).toBe(0);

    const t = setupType();
    try {
      const viaTree = await t.svc.request("Şifre", "gizli", false, "s2");
      expect(viaTree).toEqual({ status: "not_found", message: "Bulamadım abi." });
      expect(t.marks).toEqual([]);
      expect(t.readLog()).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  test("yazılamayan rolde (button) 'Bu alana yazamıyorum abi.'; işaretlenmez ve yazılmaz", async () => {
    const t = setupType();
    try {
      const r = await t.svc.request("Yeni sohbet", "kediler", false, "s1");
      expect(r).toEqual({ status: "not_writable", message: "Bu alana yazamıyorum abi." });
      expect(t.marks).toEqual([]);
      expect(t.readLog()).toEqual([]);
      expect(t.svc.pendingCount()).toBe(0);
    } finally {
      t.cleanup();
    }
  });

  test("EditableText yoksa 'Bu alana yazamıyorum abi.'; yazıldı denmez", async () => {
    const t = setupType({ mode: "no_editable_text" });
    try {
      const req = await t.svc.request("Arama", "kediler", false, "s1");
      expect(req.status).toBe("awaiting");
      const reply = await t.svc.reply("s1", "yaz");
      expect(reply?.outcome).toBe("approved");
      expect(reply?.message).toBe("Bu alana yazamıyorum abi.");
      expect(reply?.type).toMatchObject({ written: false, reason: "no_editable_text" });
      expect(t.readLog()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });

  test("doğrulama uyuşmazsa gerçek okunan metin söylenir; uydurulmaz", async () => {
    const t = setupType({ mode: "mismatch", actual: "kediler!" });
    try {
      await t.svc.request("Arama", "kediler", false, "s1");
      const reply = await t.svc.reply("s1", "yaz");
      expect(reply?.outcome).toBe("approved");
      expect(reply?.type).toMatchObject({ written: true, verified: true, actual: "kediler!" });
      expect(reply?.message).toBe("Yazdım ama alanda 'kediler!' görünüyor abi.");
      expect(t.readLog()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });

  test("metin geri okunamazsa 'Yazdım abi ama doğrulayamadım.'; 'Yazdım abi.' denmez", async () => {
    const t = setupType({ mode: "unverified" });
    try {
      await t.svc.request("Arama", "kediler", false, "s1");
      const reply = await t.svc.reply("s1", "yaz");
      expect(reply?.message).toBe("Yazdım abi ama doğrulayamadım.");
      expect(reply?.type).toMatchObject({ written: true, verified: false });
    } finally {
      t.cleanup();
    }
  });

  test("Enter yalnızca açıkça istendiğinde çağrılır; aksi halde hiç dokunulmaz", async () => {
    const t = setupType();
    try {
      const req = await t.svc.request("Arama", "kediler", false, "s1");
      expect(req.status).toBe("awaiting");
      expect((req as any).message).not.toContain("Enter");
      const reply = await t.svc.reply("s1", "yaz");
      expect(reply?.message).toBe("Yazdım abi.");
      expect(reply?.type?.enter).toBeUndefined();
      expect(t.readLog()[0].enterRequested).toBe(false);
      expect(t.readLog()[0].args).not.toContain("--enter");
    } finally {
      t.cleanup();
    }
  });

  test("Enter istenirse soru söyler ve aynı onayla Action activate çağrılır", async () => {
    const t = setupType();
    try {
      const req = await t.svc.request("Arama", "kediler", true, "s1");
      expect(req).toMatchObject({
        status: "awaiting",
        message: "'Arama' alanındaki içindekini silip 'kediler' yazıp Enter'a basayım mı abi?",
      });
      const reply = await t.svc.reply("s1", "yaz");
      expect(reply?.outcome).toBe("approved");
      expect(reply?.message).toBe("Yazdım abi. Enter'a bastım.");
      expect(reply?.type?.enter).toEqual({ pressed: true, action: "activate" });
      expect(t.readLog()[0].enterRequested).toBe(true);
      expect(t.readLog()[0].args).toContain("--enter");
      expect(t.readLog()[0].enter).toBe("activate");
    } finally {
      t.cleanup();
    }
  });

  test("Enter istendi ama aksiyon yoksa 'Enter'a basamadım.' denir; uydurulmaz", async () => {
    const t = setupType({ mode: "enter_no_action" });
    try {
      await t.svc.request("Arama", "kediler", true, "s1");
      const reply = await t.svc.reply("s1", "yaz");
      expect(reply?.message).toBe("Yazdım abi. Enter'a basamadım.");
      expect(reply?.type?.enter).toEqual({ pressed: false, action: undefined, reason: "no_action" });
    } finally {
      t.cleanup();
    }
  });

  test("bulunamayan alanda 'Bulamadım abi.'; işaretlenmez ve yazılmaz", async () => {
    const t = setupType();
    try {
      const r = await t.svc.request("olmayan alan", "kediler", false, "s1");
      expect(r).toEqual({ status: "not_found", message: "Bulamadım abi." });
      expect(t.svc.pendingCount()).toBe(0);
      expect(t.readLog()).toEqual([]);
      expect(t.marks).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  test("runAction type_element: onay sorusunu sohbete + sesli verir, proposed döner; hataları doğru statüde döner", async () => {
    const steps: { text: string; kind?: string }[] = [];
    const spoken: string[] = [];
    const r = await runAction(
      { action: "type_element", query: "Arama", text: "kediler" },
      {
        session: "s1",
        step: (text: string, kind?: string) => steps.push({ text, kind }),
        speak: (text: string) => spoken.push(text),
        type: {
          request: async () => ({ status: "awaiting", message: "soru", output: "{\"awaiting_confirmation\":true}" }),
          reply: async () => null,
        },
      } as any,
    );
    expect(r.status).toBe("proposed");
    expect(steps).toEqual([{ text: "soru", kind: "confirm" }]);
    expect(spoken).toEqual(["soru"]);

    const miss = await runAction(
      { action: "type_element", query: "olmayan", text: "x" },
      {
        session: "s1",
        type: {
          request: async () => ({ status: "not_found", message: "Bulamadım abi." }),
          reply: async () => null,
        },
      } as any,
    );
    expect(miss).toEqual({ status: "error", message: "Bulamadım abi." });

    const blocked = await runAction(
      { action: "type_element", query: "Şifre", text: "x" },
      {
        session: "s1",
        type: {
          request: async () => ({ status: "not_writable", message: "Bu alana yazamıyorum abi." }),
          reply: async () => null,
        },
      } as any,
    );
    expect(blocked).toEqual({ status: "denied", message: "Bu alana yazamıyorum abi." });
  });

  test("typeQuestion / typeOutcomeMessage / classifyTypeReply", () => {
    expect(typeQuestion("Arama", "kediler")).toBe(
      "'Arama' alanındaki içindekini silip 'kediler' yazayım mı abi?",
    );
    expect(typeQuestion("Arama", "kediler", true)).toBe(
      "'Arama' alanındaki içindekini silip 'kediler' yazıp Enter'a basayım mı abi?",
    );
    expect(typeOutcomeMessage("kediler", { ok: true, written: true, verified: true, actual: "kediler" })).toBe(
      "Yazdım abi.",
    );
    expect(typeOutcomeMessage("kediler", { ok: true, written: true, verified: true, actual: "başka" })).toBe(
      "Yazdım ama alanda 'başka' görünüyor abi.",
    );
    expect(typeOutcomeMessage("kediler", { ok: true, written: true, verified: true, actual: "" })).toBe(
      "Yazdım ama alan boş görünüyor abi.",
    );
    expect(typeOutcomeMessage("kediler", { ok: true, written: false, reason: "no_editable_text" })).toBe(
      "Bu alana yazamıyorum abi.",
    );
    expect(typeOutcomeMessage("kediler", { ok: false, written: false, reason: "helper_error" })).toBe(
      "Yazamadım abi.",
    );
    for (const w of ["yaz", "evet", "onayla"]) expect(classifyTypeReply(w)).toBe("approve");
    for (const w of ["yok", "vazgeç", "Esc", "yazma"]) expect(classifyTypeReply(w)).toBe("deny");
    expect(classifyTypeReply("bugün hava nasıl")).not.toBe("approve");
    expect(classifyTypeReply("bugün hava nasıl")).not.toBe("deny");
  });
});

describe("type_element — niyet tanıma ve ayrım", () => {
  test("'X'e şunu yaz: ...' ve 'arama kutusuna kediler yaz' type_element niyeti üretir", () => {
    expect(extractTypeIntent("Arama kutusuna kediler yaz")).toEqual({ query: "Arama", text: "kediler", enter: false });
    expect(extractTypeIntent("Arama kutusuna kediler yaz abi")).toEqual({ query: "Arama", text: "kediler", enter: false });
    expect(extractTypeIntent("Arama kutusuna 'kediler' yaz")).toEqual({ query: "Arama", text: "kediler", enter: false });
    expect(extractTypeIntent("Arama alanına şunu yaz: kediler")).toEqual({ query: "Arama", text: "kediler", enter: false });
    expect(extractTypeIntent("Message Yaren'e şunu yaz: merhaba")).toEqual({
      query: "Message Yaren",
      text: "merhaba",
      enter: false,
    });
    expect(extractTypeIntent("Message Yaren'e merhaba yaz")).toEqual({
      query: "Message Yaren",
      text: "merhaba",
      enter: false,
    });
    expect(extractTypeIntent("Notlar alanına merhaba dünya yaz")).toEqual({
      query: "Notlar",
      text: "merhaba dünya",
      enter: false,
    });
    expect(isTypeIntent("Arama kutusuna kediler yaz")).toBe(true);
  });

  test("'yaz ve enter'a bas' yalnızca açıkça söylenirse enter:true olur", () => {
    expect(extractTypeIntent("Arama kutusuna kediler yaz ve enter'a bas")).toEqual({
      query: "Arama",
      text: "kediler",
      enter: true,
    });
    expect(extractTypeIntent("Arama alanına şunu yaz: kediler ve enter'a bas")).toEqual({
      query: "Arama",
      text: "kediler",
      enter: true,
    });
    expect(extractTypeIntent("Arama kutusuna enter yaz")).toEqual({ query: "Arama", text: "enter", enter: false });
  });

  test("'X'e bas' press_element, 'X nerede' Guide kalır; type_element tetiklemez", () => {
    expect(extractTypeIntent("Yeni sohbet'e bas")).toBeNull();
    expect(extractPressQuery("Yeni sohbet'e bas")).toBe("Yeni sohbet");
    expect(extractTypeIntent("Yenile düğmesine bas")).toBeNull();
    expect(extractPressQuery("Yenile düğmesine bas")).toBe("Yenile");
    expect(extractTypeIntent("Yeni sohbet nerede")).toBeNull();
    expect(extractGuideQuery("Yeni sohbet nerede")).toBe("Yeni sohbet");
    expect(extractTypeIntent("Close Tab'ı göster")).toBeNull();
    expect(extractGuideQuery("Close Tab'ı göster")).toBe("Close Tab");
  });

  test("alan hedefi olmayan 'yaz' cümleleri type_element sayılmaz", () => {
    expect(extractTypeIntent("bana bir şiir yaz: sonsuzluk")).toBeNull();
    expect(extractTypeIntent("şiir yaz")).toBeNull();
    expect(extractTypeIntent("Arama kutusuna yaz")).toBeNull();
    expect(extractTypeIntent("bugün hava nasıl")).toBeNull();
  });
});
