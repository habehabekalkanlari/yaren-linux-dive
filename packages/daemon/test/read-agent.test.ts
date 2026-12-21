import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAction } from "../src/actions";
import {
  MAX_READ_CHARS,
  lookupGuide,
  pressAtspiNode,
  readAtspiNode,
  readAtspiWindow,
  type GuideResult,
} from "../src/guide";
import {
  extractGuideQuery,
  extractPressQuery,
  extractReadElementIntent,
  extractReadWindowIntent,
  extractTaskIntent,
  extractTypeIntent,
  isReadElementIntent,
  isReadWindowIntent,
  isTypeIntent,
} from "../src/intent";
import { PressService } from "../src/press";
import { ReadService, type ReadServiceDeps } from "../src/read";
import { TaskService, validateTaskStep, type TaskIO } from "../src/task";
import type { TaskStep } from "../src/task";
import { WorkflowStore, buildWorkflow, matchWorkflow, workflowBlockReason, type Workflow } from "../src/workflows";
import { post, readSse, startDaemon } from "./helpers";

const DENEME: GuideResult = { found: true, name: "Deneme", role: "entry", x: 40, y: 40, width: 200, height: 32 };
const YENILE: GuideResult = { found: true, name: "Yenile", role: "push button", x: 260, y: 40, width: 100, height: 32 };

/* ---- fake AT-SPI helper: --read / --read-window / --type ---- */
const FAKE_READ_HELPER = `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const log = process.env.FAKE_READ_LOG;
const mode = process.env.FAKE_READ_MODE || "ok";
const di = args.indexOf("--");
const query = di >= 0 ? args[di + 1] : "";
const ni = args.indexOf("--name");
const name = ni >= 0 ? args[ni + 1] : "";
const ri = args.indexOf("--role");
const role = ri >= 0 ? args[ri + 1] : "";
const ti = args.indexOf("--title");
const title = ti >= 0 ? args[ti + 1] : "";
const txi = args.indexOf("--text");
const writtenText = txi >= 0 ? args[txi + 1] : "";
if (log) appendFileSync(log, JSON.stringify({ args, query, name, role, title }) + "\\n");
if (args.includes("--type")) {
  console.log(JSON.stringify({ ok: true, found: true, name: name || query || "Deneme", role: role || "entry", written: true, verified: true, actual: writtenText }));
  process.exit(0);
}
if (args.includes("--read-window")) {
  if (mode === "window_not_found") {
    console.log(JSON.stringify({ ok: true, found: false, name: "", role: "", text: "", truncated: false, items: [], reason: "not_found" }));
  } else if (mode === "window_empty") {
    console.log(JSON.stringify({ ok: true, found: true, name: name || title || "Pencere", role: "window", text: "", truncated: false, items: [] }));
  } else if (mode === "window_long") {
    const text = "x".repeat(${MAX_READ_CHARS + 500});
    console.log(JSON.stringify({ ok: true, found: true, name: title || "Uzun Pencere", role: "window", text, truncated: false, items: [{ name: "x".repeat(10), role: "label" }] }));
  } else {
    const text = process.env.FAKE_WINDOW_TEXT ?? "Deneme\\nköpekler\\nYenile";
    console.log(JSON.stringify({
      ok: true, found: true, name: title || "Yaren Test", role: "window", text, truncated: false,
      items: [
        { name: "Deneme", role: "label" },
        { name: "köpekler", role: "entry" },
        { name: "Yenile", role: "push button" },
      ],
    }));
  }
  process.exit(0);
}
if (mode === "not_found") {
  console.log(JSON.stringify({ ok: true, found: false, name: "", role: "", text: "", truncated: false, reason: "not_found" }));
} else if (mode === "no_text") {
  console.log(JSON.stringify({ ok: true, found: true, name: name || query || "Deneme", role: role || "entry", text: "", truncated: false, reason: "no_text" }));
} else if (mode === "long") {
  console.log(JSON.stringify({ ok: true, found: true, name: name || "Deneme", role: role || "entry", text: "a".repeat(${MAX_READ_CHARS + 300}), truncated: false }));
} else {
  const text = process.env.FAKE_READ_TEXT ?? "köpekler";
  console.log(JSON.stringify({ ok: true, found: true, name: name || query || "Deneme", role: role || "entry", text, truncated: false }));
}
`;

function setupRead(opts: { mode?: string; lookup?: GuideResult; text?: string; windowText?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "yaren-read-"));
  const helper = join(dir, "fake-atspi-read.mjs");
  const log = join(dir, "call.log");
  writeFileSync(helper, FAKE_READ_HELPER);
  const env: Record<string, string> = {
    FAKE_READ_LOG: log,
    FAKE_READ_MODE: opts.mode ?? "ok",
  };
  if (opts.text !== undefined) env.FAKE_READ_TEXT = opts.text;
  if (opts.windowText !== undefined) env.FAKE_WINDOW_TEXT = opts.windowText;

  const marks: { q: string; result: unknown }[] = [];
  let lookupCalls = 0;
  let readCalls = 0;
  let windowCalls = 0;
  const deps: ReadServiceDeps = {
    lookup: async () => {
      lookupCalls++;
      return opts.lookup ?? DENEME;
    },
    mark: (q, result) => marks.push({ q, result }),
    read: async (q, target) => {
      readCalls++;
      return readAtspiNode(q, { target, helperPath: helper, python: process.execPath, env });
    },
    readWindow: async (title) => {
      windowCalls++;
      return readAtspiWindow(title, { helperPath: helper, python: process.execPath, env });
    },
  };
  const svc = new ReadService(deps);
  const readLog = () =>
    existsSync(log)
      ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return {
    svc,
    deps,
    env,
    helper,
    marks,
    readLog,
    counts: () => ({ lookupCalls, readCalls, windowCalls }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("read_element / read_window — doğrulama ve niyet", () => {
  test("validateAction read_element/read_window kırpar; boş query ve geçersiz title reddedilir", () => {
    expect(validateAction({ action: "read_element", query: "  Deneme  " })).toEqual({ action: "read_element", query: "Deneme" });
    expect(validateAction({ action: "read_element", query: "   " })).toBeNull();
    expect(validateAction({ action: "read_element" })).toBeNull();
    expect(validateAction({ action: "read_window" })).toEqual({ action: "read_window" });
    expect(validateAction({ action: "read_window", title: "  Ayarlar  " })).toEqual({ action: "read_window", title: "Ayarlar" });
    expect(validateAction({ action: "read_window", title: "   " })).toEqual({ action: "read_window" });
    expect(validateAction({ action: "read_window", title: 42 })).toBeNull();
  });

  test("validateTaskStep read_element/read_window adımlarını kabul eder", () => {
    expect(validateTaskStep({ action: "read_element", query: "  Deneme " })).toEqual({ action: "read_element", query: "Deneme" });
    expect(validateTaskStep({ action: "read_element", query: "" })).toBeNull();
    expect(validateTaskStep({ action: "read_window" })).toEqual({ action: "read_window" });
    expect(validateTaskStep({ action: "read_window", title: " Ayarlar " })).toEqual({ action: "read_window", title: "Ayarlar" });
    expect(validateTaskStep({ action: "read_window", title: 7 })).toBeNull();
  });

  test("niyet ayrımı: 'X'i oku' read_element, 'ekranda ne yazıyor' read_window; guide/press/type bozulmaz", () => {
    expect(extractReadElementIntent("Deneme alanını oku")).toBe("Deneme");
    expect(extractReadElementIntent("Deneme'yi oku")).toBe("Deneme");
    expect(extractReadElementIntent("Deneme alanında ne yazıyor?")).toBe("Deneme");
    expect(extractReadElementIntent("Arama kutusunda ne yazıyor")).toBe("Arama");
    expect(isReadElementIntent("Close Tab'ı oku abi")).toBe(true);
    expect(extractReadElementIntent("ekranda ne yazıyor")).toBeNull();
    expect(extractReadElementIntent("bu pencereyi oku")).toBeNull();

    expect(extractReadWindowIntent("ekranda ne yazıyor")).toEqual({ title: null });
    expect(extractReadWindowIntent("bu pencereyi oku")).toEqual({ title: null });
    expect(extractReadWindowIntent("aktif pencereyi oku")).toEqual({ title: null });
    expect(extractReadWindowIntent("bu pencerede ne yazıyor")).toEqual({ title: null });
    expect(extractReadWindowIntent("Ayarlar penceresini oku")).toEqual({ title: "Ayarlar" });
    expect(isReadWindowIntent("ekranda ne yazıyor")).toBe(true);

    expect(extractGuideQuery("Deneme alanını oku")).toBeNull();
    expect(extractPressQuery("Deneme alanını oku")).toBeNull();
    expect(extractTypeIntent("Deneme alanını oku")).toBeNull();
    expect(isTypeIntent("Deneme alanını oku")).toBe(false);
    expect(extractGuideQuery("Close Tab nerede")).toBe("Close Tab");
    expect(extractPressQuery("Yenile düğmesine bas")).toBe("Yenile");
    expect(extractTypeIntent("Deneme alanına kediler yaz")).toEqual({ query: "Deneme", text: "kediler", enter: false });
  });

  test("birleşik cümlede read adımı zincire girer: 'Deneme alanını oku ve Yenile'ye bas'", () => {
    expect(extractTaskIntent("Deneme alanını oku ve Yenile'ye bas")).toEqual({
      steps: [
        { action: "read_element", query: "Deneme" },
        { action: "press_element", query: "Yenile" },
      ],
    });
    expect(extractTaskIntent("Deneme alanına kediler yaz ve Deneme alanını oku")).toEqual({
      steps: [
        { action: "type_element", query: "Deneme", text: "kediler" },
        { action: "read_element", query: "Deneme" },
      ],
    });
    expect(extractTaskIntent("Deneme alanını oku ve bu pencereyi oku")).toEqual({
      steps: [
        { action: "read_element", query: "Deneme" },
        { action: "read_window" },
      ],
    });
    expect(extractTaskIntent("Deneme alanını oku")).toBeNull(); // tek adım
  });
});

describe("read_element — mock AT-SPI Text okuma", () => {
  test("okuma: Guide ile bul/işaretle, AT-SPI Text ile oku, cevap 'Deneme' alanını okudum abi: köpekler", async () => {
    const t = setupRead();
    try {
      const r = await t.svc.element("Deneme");
      expect(r.status).toBe("ok");
      expect(r.message).toBe("'Deneme' alanını okudum abi: köpekler");
      expect(JSON.parse(r.output)).toEqual({
        found: true,
        name: "Deneme",
        role: "entry",
        text: "köpekler",
        truncated: false,
      });
      expect(t.marks).toHaveLength(1);
      expect(t.marks[0]).toMatchObject({ q: "Deneme", result: { name: "Deneme", role: "entry" } });
      const calls = t.readLog();
      expect(calls).toHaveLength(1);
      expect(calls[0].args).toContain("--read");
      expect(calls[0]).toMatchObject({ query: "Deneme", name: "Deneme", role: "entry" });
    } finally {
      t.cleanup();
    }
  });

  test("şifre alanı ASLA okunmaz, işaretlenmez, metni söylenmez", async () => {
    const pwd: GuideResult = { found: true, name: "Şifre", role: "password text", x: 1, y: 2, width: 10, height: 10 };
    const t = setupRead({ lookup: pwd, text: "gizli-sifre" });
    try {
      const r = await t.svc.element("Şifre");
      expect(r.status).toBe("not_found");
      expect(r.message).toBe("Bulamadım abi");
      expect(r.message).not.toContain("gizli");
      expect(t.marks).toEqual([]);
      expect(t.counts().readCalls).toBe(0);
      expect(t.readLog()).toEqual([]);
    } finally {
      t.cleanup();
    }

    // Guide ağacında şifre alanı hiç yok sayılır; okuma/İşaretleme çağrılmaz.
    const treeMarks: unknown[] = [];
    let readCalls = 0;
    const svc = new ReadService({
      lookup: (q) => lookupGuide(q, { env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify([{ name: "Şifre", role: "password text", x: 1, y: 2, width: 10, height: 10 }]) } }),
      mark: (q, r) => treeMarks.push({ q, r }),
      read: async () => {
        readCalls++;
        return { ok: true, found: true, name: "Şifre", role: "password text", text: "gizli", truncated: false };
      },
      readWindow: async () => ({ ok: true, found: false }),
    });
    const viaTree = await svc.element("Şifre");
    expect(viaTree.message).toBe("Bulamadım abi");
    expect(treeMarks).toEqual([]);
    expect(readCalls).toBe(0);
  });

  test("bulunamama: Guide bulamazsa veya helper not_found derse 'Bulamadım abi'", async () => {
    const miss = setupRead({ lookup: { found: false } });
    try {
      const r = await miss.svc.element("Olmayan");
      expect(r.status).toBe("not_found");
      expect(r.message).toBe("Bulamadım abi");
      expect(miss.marks).toEqual([]);
      expect(miss.readLog()).toEqual([]);
    } finally {
      miss.cleanup();
    }

    const helperMiss = setupRead({ mode: "not_found" });
    try {
      const r = await helperMiss.svc.element("Deneme");
      expect(r.status).toBe("not_found");
      expect(r.message).toBe("Bulamadım abi");
    } finally {
      helperMiss.cleanup();
    }
  });

  test("Text arayüzü yoksa 'Bunu okuyamıyorum abi'", async () => {
    const t = setupRead({ mode: "no_text" });
    try {
      const r = await t.svc.element("Deneme");
      expect(r.status).toBe("unreadable");
      expect(r.message).toBe("Bunu okuyamıyorum abi");
      expect(JSON.parse(r.output)).toMatchObject({ found: true, reason: "no_text" });
    } finally {
      t.cleanup();
    }
  });

  test("4000 karakter sınırı: fazlası kesilir, truncated true, cevaba 'devamı var abi' eklenir", async () => {
    const t = setupRead({ mode: "long" });
    try {
      const r = await t.svc.element("Deneme");
      expect(r.status).toBe("ok");
      const out = JSON.parse(r.output);
      expect(out.text).toHaveLength(MAX_READ_CHARS);
      expect(out.truncated).toBe(true);
      expect(r.message.endsWith("devamı var abi")).toBe(true);
      expect(r.message).not.toContain("a".repeat(MAX_READ_CHARS + 1));
    } finally {
      t.cleanup();
    }

    const w = setupRead({ mode: "window_long" });
    try {
      const r = await w.svc.window();
      expect(r.status).toBe("ok");
      const out = JSON.parse(r.output);
      expect(out.text).toHaveLength(MAX_READ_CHARS);
      expect(out.truncated).toBe(true);
      expect(r.message.endsWith("devamı var abi")).toBe(true);
    } finally {
      w.cleanup();
    }
  });
});

describe("read_window — pencere metinlerini sırayla toplama (mock)", () => {
  test("aktif pencere okunur; items sırası korunur, cevap pencere adını ve metni söyler", async () => {
    const t = setupRead();
    try {
      const r = await t.svc.window();
      expect(r.status).toBe("ok");
      expect(r.message).toBe("'Yaren Test' penceresini okudum abi:\nDeneme\nköpekler\nYenile");
      expect(JSON.parse(r.output)).toEqual({
        found: true,
        name: "Yaren Test",
        role: "window",
        text: "Deneme\nköpekler\nYenile",
        truncated: false,
        items: [
          { name: "Deneme", role: "label" },
          { name: "köpekler", role: "entry" },
          { name: "Yenile", role: "push button" },
        ],
      });
      const calls = t.readLog();
      expect(calls).toHaveLength(1);
      expect(calls[0].args).toContain("--read-window");
      expect(calls[0].args).not.toContain("--title");
    } finally {
      t.cleanup();
    }
  });

  test("başlık verilirse --title ile geçer; bulunamayan pencere 'Bulamadım abi'; boş pencerede metin yok denir", async () => {
    const t = setupRead();
    try {
      const r = await t.svc.window("Ayarlar");
      expect(r.status).toBe("ok");
      expect(r.message).toContain("'Ayarlar' penceresini okudum abi:");
      expect(t.readLog()[0].args).toContain("--title");
      expect(t.readLog()[0].title).toBe("Ayarlar");
    } finally {
      t.cleanup();
    }

    const miss = setupRead({ mode: "window_not_found" });
    try {
      const r = await miss.svc.window("Olmayan Pencere");
      expect(r.status).toBe("not_found");
      expect(r.message).toBe("Bulamadım abi");
    } finally {
      miss.cleanup();
    }

    const empty = setupRead({ mode: "window_empty" });
    try {
      const r = await empty.svc.window();
      expect(r.status).toBe("ok");
      expect(r.message).toBe("'Pencere' penceresinde okunacak metin yok abi.");
    } finally {
      empty.cleanup();
    }
  });

  test("readAtspiWindow JSON alanlarını (found,name,role,text,truncated,items) ayrıştırır", async () => {
    const t = setupRead({ windowText: "Merhaba\nDünya" });
    try {
      const r = await readAtspiWindow("Yaren Test", { helperPath: t.helper, python: process.execPath, env: t.env });
      expect(r).toMatchObject({
        ok: true,
        found: true,
        name: "Yaren Test",
        role: "window",
        text: "Merhaba\nDünya",
        truncated: false,
      });
      expect(r.items).toHaveLength(3);
    } finally {
      t.cleanup();
    }
  });
});

describe("zincirde read ve tarifte read", () => {
  test("'Deneme alanını oku ve Yenile'ye bas': plan 2 adım, okuma hemen çalışır, sonra press onayı", async () => {
    const t = setupRead();
    try {
      const marks: unknown[] = [];
      const events: { text: string; kind?: string }[] = [];
      const spoken: string[] = [];
      const io: TaskIO = {
        session: "s1",
        step: (text, kind) => events.push({ text, kind }),
        speak: (text) => spoken.push(text),
      };
      const press = new PressService({
        lookup: async (q) => (q === "Yenile" ? YENILE : { found: false }),
        mark: (q, r) => marks.push({ q, r }),
        press: async (q, target) => ({ ok: true, found: true, pressed: true, changed: false, name: target?.name, role: target?.role }),
      });
      const svc = new TaskService({
        guide: async () => ({ result: DENEME, speech: "Deneme burada abi." }),
        press,
        read: t.svc,
      });
      const intent = extractTaskIntent("Deneme alanını oku ve Yenile'ye bas")!;
      const first = await svc.start(intent.steps, io);
      expect(first.outcome).toBe("awaiting");
      expect(events[0].text).toBe("2 adım abi: 1) Deneme oku 2) Yenile düğmesine bas");
      expect(events.map((e) => e.text)).toContain("'Deneme' alanını okudum abi: köpekler");
      expect(events.map((e) => e.text)).toContain("1. adım tamam abi");
      expect(events.at(-1)).toMatchObject({ text: "Yenile düğmesine basayım mı abi?", kind: "confirm" });
      expect(spoken).toContain("'Deneme' alanını okudum abi: köpekler");
      expect(t.marks).toHaveLength(1);
      expect(marks).toHaveLength(1);

      const done = await svc.reply("s1", "bas", io);
      expect(done?.outcome).toBe("completed");
      expect(events.map((e) => e.text)).toContain("2. adım tamam abi");
      expect(t.readLog()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });

  test("okuma adımı başarısız olursa zincir durur ve sonraki adım çalışmaz", async () => {
    const t = setupRead({ mode: "no_text" });
    try {
      const events: string[] = [];
      let presses = 0;
      const svc = new TaskService({
        guide: async () => ({ result: DENEME, speech: "Deneme burada abi." }),
        read: t.svc,
        press: {
          request: async () => {
            presses++;
            return { status: "awaiting", message: "Yenile düğmesine basayım mı abi?", output: "{}" };
          },
          reply: async () => null,
        },
      });
      const r = await svc.start(
        [
          { action: "read_element", query: "Deneme" },
          { action: "press_element", query: "Yenile" },
        ],
        { session: "s1", step: (text) => events.push(text) },
      );
      expect(r.outcome).toBe("failed");
      expect(r.message).toBe("1. adımda durdum abi: Bunu okuyamıyorum abi");
      expect(presses).toBe(0);
    } finally {
      t.cleanup();
    }
  });

  test("tarif kalıbına read adımı eklenir, diske yazılıp okunur, parametreyle eşleşir; şifre okuma adımı engellenir", () => {
    const sentence = "Deneme alanına kediler yaz ve Deneme alanını oku";
    const steps: TaskStep[] = [
      { action: "type_element", query: "Deneme", text: "kediler" },
      { action: "read_element", query: "Deneme" },
    ];
    const built = buildWorkflow(sentence, steps)!;
    expect(built.key).toBe("deneme alanina {metin} yaz ve deneme alanini oku");
    expect(built.sentence).toBe("Deneme alanına {metin} yaz ve Deneme alanını oku");
    expect(built.steps).toEqual([
      { action: "type_element", query: "Deneme", text: "{metin}" },
      { action: "read_element", query: "Deneme" },
    ]);
    expect(workflowBlockReason(sentence, steps)).toBeNull();

    const dir = mkdtempSync(join(tmpdir(), "yaren-wf-read-"));
    try {
      const path = join(dir, "workflows.json");
      const store = new WorkflowStore(path);
      const w: Workflow = { id: "w-read", ...built, createdAt: 1, lastUsedAt: 1, runCount: 0 };
      store.add(w);
      const raw = readFileSync(path, "utf8");
      expect(raw).toContain('"action": "read_element"');
      expect(raw).not.toContain("kediler");
      const reloaded = new WorkflowStore(path).get("w-read")!;
      expect(reloaded.steps[1]).toEqual({ action: "read_element", query: "Deneme" });

      const hit = matchWorkflow("Deneme alanına köpekler yaz ve Deneme alanını oku", [reloaded])!;
      expect(hit.steps).toEqual([
        { action: "type_element", query: "Deneme", text: "köpekler" },
        { action: "read_element", query: "Deneme" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // read_window adımı da depoda korunur.
    const dir2 = mkdtempSync(join(tmpdir(), "yaren-wf-window-"));
    try {
      const path = join(dir2, "workflows.json");
      const store = new WorkflowStore(path);
      const builtWin = buildWorkflow("Deneme alanına kediler yaz ve bu pencereyi oku", [
        { action: "type_element", query: "Deneme", text: "kediler" },
        { action: "read_window" },
      ])!;
      store.add({ id: "w-win", ...builtWin, createdAt: 1, lastUsedAt: 1, runCount: 0 });
      expect(new WorkflowStore(path).get("w-win")!.steps[1]).toEqual({ action: "read_window" });
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }

    // Şifre alanını okuyan adım tarife kaydedilmez.
    expect(
      workflowBlockReason("Deneme alanına kediler yaz ve Şifre alanını oku", [
        { action: "type_element", query: "Deneme", text: "kediler" },
        { action: "read_element", query: "Şifre" },
      ]),
    ).toBe("şifre alanı");
  });
});

async function freePort(): Promise<number> {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
  const port = s.port;
  s.stop(true);
  return port;
}

describe("read — daemon uçtan uca: 'Deneme alanını oku' ve 'bu pencereyi oku'", () => {
  test("tek adımlı okuma niyetleri model olmadan çalışır; cevaplar birebir; zincirde read ve tarifte read", async () => {
    const helpers = mkdtempSync(join(tmpdir(), "yaren-read-helpers-"));
    writeFileSync(join(helpers, "atspi_guide.py"), FAKE_READ_HELPER);
    const tree = [
      { name: "Deneme", role: "entry", x: 40, y: 40, width: 200, height: 32 },
      { name: "Yenile", role: "push button", x: 260, y: 40, width: 100, height: 32 },
    ];
    const d = await startDaemon({
      port: await freePort(),
      providerPorts: [await freePort(), await freePort(), await freePort()],
      env: {
        YAREN_GUIDE_MOCK_JSON: JSON.stringify(tree),
        YAREN_HELPERS_DIR: helpers,
        YAREN_PYTHON: process.execPath,
        FAKE_WINDOW_TEXT: "Deneme\nköpekler\nYenile",
        YAREN_SCHEDULER: "0",
        YAREN_VOICE_PREWARM: "0",
      },
    });
    const stepTexts = (events: { ev: string; data: any }[]) =>
      events.filter((e) => e.ev === "step").map((e) => e.data.text as string);
    try {
      const session = await (await post(d.base, "/sessions", { title: "oku" })).json();
      const sid = session.session.id;

      const el = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "Deneme alanını oku" }));
      expect(el.some((e) => e.ev === "no_model")).toBe(false);
      expect(stepTexts(el)).toContain("'Deneme' alanını okudum abi: köpekler");

      const win = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "bu pencereyi oku" }));
      expect(win.some((e) => e.ev === "no_model")).toBe(false);
      expect(stepTexts(win)).toContain("'Yaren Test' penceresini okudum abi:\nDeneme\nköpekler\nYenile");

      // Zincirde read: yaz onayından sonra okuma adımı çalışır; zincir bitince öğrenme sorusu gelir.
      await readSse(await post(d.base, "/chat/stream", { session: sid, text: "Deneme alanına kediler yaz ve Deneme alanını oku" }));
      const chainDone = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "yaz" }));
      const chainSteps = stepTexts(chainDone);
      expect(chainSteps).toContain("2. adım tamam abi");
      expect(chainSteps).toContain("'Deneme' alanını okudum abi: köpekler");

      // Tarifte read: öğren; workflows.json'da read_element adımı var, gerçek metin yok.
      const learned = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "öğren" }));
      expect(stepTexts(learned).some((t) => t.startsWith("Öğrendim abi:"))).toBe(true);
      const wfRaw = readFileSync(join(d.data, "workflows.json"), "utf8");
      expect(wfRaw).toContain('"action": "read_element"');
      expect(wfRaw).not.toContain("kediler");

      // Farklı parametreyle aynı cümle tariften çalışır: okuma adımı yine çalışır.
      const replay = await readSse(
        await post(d.base, "/chat/stream", { session: sid, text: "Deneme alanına köpekler yaz ve Deneme alanını oku" }),
      );
      const replaySteps = stepTexts(replay);
      expect(replay.some((e) => e.ev === "no_model")).toBe(false);
      expect(replaySteps).toContain('Bunu biliyorum abi. 2 adım abi: 1) Deneme alanına "köpekler" yaz 2) Deneme oku');
      await readSse(await post(d.base, "/chat/stream", { session: sid, text: "yaz" }));
      // Farklı parametreyle okuma da yine "köpekler" döner (fake helper sabit metin veriyor).
      expect(wfRaw).toContain("{metin}");
    } finally {
      await d.stop();
      rmSync(helpers, { recursive: true, force: true });
    }
  }, 40000);
});
