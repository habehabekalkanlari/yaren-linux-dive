import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskStep } from "../src/task";
import {
  LEARN_QUESTION,
  RECIPE_FAILED,
  WorkflowService,
  WorkflowStore,
  buildWorkflow,
  classifyLearnReply,
  compileWorkflowKey,
  extractForgetTarget,
  isListWorkflowsIntent,
  matchWorkflow,
  workflowBlockReason,
  workflowKey,
  type Workflow,
  type WorkflowIO,
} from "../src/workflows";
import { post, readSse, startDaemon } from "./helpers";

const SENTENCE = "Deneme alanına kediler yaz ve Yenile düğmesine bas";
const STEPS: TaskStep[] = [
  { action: "type_element", query: "Deneme", text: "kediler" },
  { action: "press_element", query: "Yenile" },
];
const KEY = "deneme alanina {metin} yaz ve yenile dugmesine bas";

function tmpFile(name = "workflows.json"): string {
  return join(mkdtempSync(join(tmpdir(), "yaren-wf-")), name);
}

function io() {
  const events: { text: string; kind?: string }[] = [];
  const spoken: string[] = [];
  const out: WorkflowIO & { events: typeof events; spoken: typeof spoken } = {
    events,
    spoken,
    step: (text, kind) => events.push({ text, kind }),
    speak: (text) => spoken.push(text),
  };
  return out;
}

function seedWorkflow(store: WorkflowStore, overrides: Partial<Workflow> = {}): Workflow {
  const built = buildWorkflow(SENTENCE, STEPS)!;
  const w: Workflow = {
    id: "w1",
    key: built.key,
    sentence: built.sentence,
    steps: built.steps,
    params: built.params,
    createdAt: 1000,
    lastUsedAt: 1000,
    runCount: 0,
    ...overrides,
  };
  store.add(w);
  return w;
}

describe("workflows — kalıp ve normalize", () => {
  test("workflowKey Türkçe sadeleştirir, noktalama atar, tek boşluk bırakır", () => {
    expect(workflowKey("  Deneme alanına KEDİLER yaz!  ")).toBe("deneme alanina kediler yaz");
    expect(workflowKey("Şunu  öğren: Görüşme   notu")).toBe("sunu ogren gorusme notu");
    expect(workflowKey("!!!")).toBe("");
  });

  test("buildWorkflow: type metni {metin} olur, cümle ve adımlar şablona döner", () => {
    const built = buildWorkflow(SENTENCE, STEPS)!;
    expect(built.key).toBe(KEY);
    expect(built.sentence).toBe("Deneme alanına {metin} yaz ve Yenile düğmesine bas");
    expect(built.params).toEqual(["metin"]);
    expect(built.steps).toEqual([
      { action: "type_element", query: "Deneme", text: "{metin}" },
      { action: "press_element", query: "Yenile" },
    ]);
    // Özgün adımlar değiştirilmez
    expect(STEPS[0]).toEqual({ action: "type_element", query: "Deneme", text: "kediler" });
  });

  test("buildWorkflow: iki type adımı {metin}, {metin2}; parametresiz veya metni cümlede olmayan zincir null", () => {
    const two = buildWorkflow("A alanına bir yaz ve B alanına iki yaz", [
      { action: "type_element", query: "A", text: "bir" },
      { action: "type_element", query: "B", text: "iki" },
    ])!;
    expect(two.key).toBe("a alanina {metin} yaz ve b alanina {metin2} yaz");
    expect(two.params).toEqual(["metin", "metin2"]);
    expect(two.steps[1]).toMatchObject({ text: "{metin2}" });

    expect(buildWorkflow("Yenile düğmesine bas", [{ action: "press_element", query: "Yenile" }])).toBeNull();
    expect(buildWorkflow("Bir şey yaz", [{ action: "type_element", query: "A", text: "yok" }])).toBeNull();
    expect(buildWorkflow("", STEPS)).toBeNull();
    expect(buildWorkflow(SENTENCE, [])).toBeNull();
  });

  test("compileWorkflowKey yalnızca tam eşleşir; parametresiz anahtar null", () => {
    const re = compileWorkflowKey(KEY)!;
    expect(re.test(workflowKey("Deneme alanına köpekler yaz ve Yenile düğmesine bas"))).toBe(true);
    expect(re.test(workflowKey("Lütfen Deneme alanına köpekler yaz ve Yenile düğmesine bas"))).toBe(false);
    expect(re.test(workflowKey("Deneme alanına köpekler yaz ve Yenile düğmesine bas lütfen"))).toBe(false);
    expect(compileWorkflowKey("deneme alanina yaz")).toBeNull();
  });
});

describe("workflows — kayıt engelleri", () => {
  test("şifre alanı, sır, şifre metni, tehlikeli etiket ve yıkıcı fiil engellenir", () => {
    expect(workflowBlockReason("Şifre alanına gizli yaz ve Tamam düğmesine bas", [
      { action: "type_element", query: "Şifre", text: "gizli" },
    ])).toBe("şifre alanı");

    expect(workflowBlockReason("Arama alanına sk-abcdefghijklmnopqrstuvwxyz yaz ve Yenile'ye bas", [
      { action: "type_element", query: "Arama", text: "sk-abcdefghijklmnopqrstuvwxyz" },
    ])).toBe("sır içeriyor");

    expect(workflowBlockReason("Arama alanına şifre yaz ve Yenile'ye bas", [
      { action: "type_element", query: "Arama", text: "şifre" },
    ])).toBe("şifre metni");

    expect(workflowBlockReason("Deneme alanına kediler yaz ve Sil düğmesine bas", [
      { action: "type_element", query: "Deneme", text: "kediler" },
      { action: "press_element", query: "Sil" },
    ])).toBe("tehlikeli etiket");

    expect(workflowBlockReason("Deneme alanını sil ve kediler yaz", [
      { action: "type_element", query: "Deneme", text: "kediler" },
    ])).toBe("yıkıcı fiil");

    expect(workflowBlockReason(SENTENCE, STEPS)).toBeNull();
  });
});

describe("workflows — eşleştirme ve parametreler", () => {
  test("matchWorkflow tam kalıbı eşler, parametreyi adımlara koyar; bulanık eşleşme yok", () => {
    const built = buildWorkflow(SENTENCE, STEPS)!;
    const w: Workflow = { id: "w1", ...built, createdAt: 1, lastUsedAt: 1, runCount: 0 };
    const hit = matchWorkflow("DENEME ALANINA köpekler YAZ VE YENİLE DÜĞMESİNE BAS!", [w])!;
    expect(hit.workflow.id).toBe("w1");
    expect(hit.steps).toEqual([
      { action: "type_element", query: "Deneme", text: "köpekler" },
      { action: "press_element", query: "Yenile" },
    ]);
    expect(matchWorkflow("Deneme alanına köpekler yaz", [w])).toBeNull();
    expect(matchWorkflow("Deneme alanına köpekler yaz ve Yenile düğmesine bas lütfen", [w])).toBeNull();
  });

  test("çok uzun, boş veya yer tutucu içeren parametre reddedilir; son kullanılan tarif kazanır", () => {
    const built = buildWorkflow(SENTENCE, STEPS)!;
    const base = { ...built, createdAt: 1, lastUsedAt: 1, runCount: 0 };
    const older: Workflow = { ...base, id: "eski" };
    const newer: Workflow = { ...base, id: "yeni", createdAt: 2, lastUsedAt: 5 };
    const hit = matchWorkflow("Deneme alanına köpekler yaz ve Yenile düğmesine bas", [newer, older])!;
    expect(hit.workflow.id).toBe("yeni");

    expect(matchWorkflow(`Deneme alanına ${"a".repeat(121)} yaz ve Yenile düğmesine bas`, [older])).toBeNull();
  });
});

describe("workflows — niyet ve onay yardımcıları", () => {
  test("classifyLearnReply: onay / ret / belirsiz", () => {
    for (const w of ["öğren", "evet", "tamam", "olur", "onayla", "yes"]) expect(classifyLearnReply(w)).toBe("approve");
    for (const w of ["yok", "gerek yok", "hayır", "iptal", "vazgeç", "no"]) expect(classifyLearnReply(w)).toBe("decline");
    for (const w of ["hava nasıl", "bugün ne yapıyoruz", ""]) expect(classifyLearnReply(w)).toBeNull();
  });

  test("extractForgetTarget ve isListWorkflowsIntent", () => {
    expect(extractForgetTarget("şunu unut: Deneme alanına {metin} yaz")).toBe("Deneme alanına {metin} yaz");
    expect(extractForgetTarget('unut "Deneme alanına {metin} yaz"')).toBe("Deneme alanına {metin} yaz");
    expect(extractForgetTarget("/unut bir şey")).toBeNull();
    expect(extractForgetTarget("hava nasıl")).toBeNull();

    expect(isListWorkflowsIntent("neler öğrendin")).toBe(true);
    expect(isListWorkflowsIntent("Ne öğrendin?")).toBe(true);
    expect(isListWorkflowsIntent("tarifleri listele")).toBe(true);
    expect(isListWorkflowsIntent("iş akışlarını göster")).toBe(true);
    expect(isListWorkflowsIntent("hava nasıl")).toBe(false);
  });
});

describe("workflows — depo (workflows.json)", () => {
  test("atomik yazar, yeniden okur; bozuk dosya çökertmez; sınır 50; remove/touch", () => {
    const path = tmpFile();
    const s1 = new WorkflowStore(path);
    const w = seedWorkflow(s1);
    expect(existsSync(path)).toBe(true);

    const s2 = new WorkflowStore(path);
    expect(s2.list().map((x) => x.id)).toEqual([w.id]);
    expect(s2.touch(w.id, 5000)!.runCount).toBe(1);
    expect(s2.remove(w.id)).toBe(true);
    expect(new WorkflowStore(path).list()).toEqual([]);

    writeFileSync(path, "{bozuk json");
    expect(new WorkflowStore(path).list()).toEqual([]);

    const many = new WorkflowStore(tmpFile("cok.json"));
    for (let i = 0; i < 55; i++) {
      many.add({ ...w, id: `w${i}`, key: `deneme {metin} ${i}`, lastUsedAt: i });
    }
    expect(many.list()).toHaveLength(50);
    expect(many.list()[0].id).toBe("w54");
  });
});

describe("workflows — öğrenme, kullanma, unutma akışı (servis)", () => {
  test("başarılı zincir öğrenme sorar; onayda gerçek metin diske yazılmaz; aynı kalıp tekrar sorulmaz", async () => {
    const path = tmpFile();
    const svc = new WorkflowService(new WorkflowStore(path), { now: () => new Date(2000), newId: () => "wf-1" });
    const out = io();

    svc.trackTask("s1", SENTENCE, STEPS);
    svc.finishTask("s1", "completed", out);
    expect(out.events.at(-1)).toEqual({ text: LEARN_QUESTION, kind: "confirm" });
    expect(out.spoken).toContain(LEARN_QUESTION);

    expect(await svc.reply("s1", "öğren", out)).toBe("learned");
    expect(svc.list()).toHaveLength(1);
    expect(svc.list()[0]).toMatchObject({
      id: "wf-1",
      key: KEY,
      sentence: "Deneme alanına {metin} yaz ve Yenile düğmesine bas",
      steps: [
        { action: "type_element", query: "Deneme", text: "{metin}" },
        { action: "press_element", query: "Yenile" },
      ],
      params: ["metin"],
      createdAt: 2000,
      runCount: 0,
    });
    const raw = readFileSync(path, "utf8");
    expect(raw).toContain("{metin}");
    expect(raw).not.toContain("kediler");

    // Aynı kalıptan tekrar: soru sorulmaz, kullanım sayacı artar.
    const out2 = io();
    svc.trackTask("s1", SENTENCE, STEPS);
    svc.finishTask("s1", "completed", out2);
    expect(out2.events).toEqual([]);
    expect(svc.list()[0].runCount).toBe(1);
  });

  test("kaydedilemeyecek zincirde soru sorulmaz; ret onayı kaydetmez; awaitingle teklif yok", async () => {
    const svc = new WorkflowService(new WorkflowStore(tmpFile()));
    const out = io();
    svc.trackTask("s1", SENTENCE, STEPS);
    svc.finishTask("s1", "awaiting", out);
    expect(out.events).toEqual([]);

    const blocked = io();
    svc.trackTask("s1", "Şifre alanına gizli yaz ve Tamam düğmesine bas", [
      { action: "type_element", query: "Şifre", text: "gizli" },
    ]);
    svc.finishTask("s1", "completed", blocked);
    expect(blocked.events).toEqual([]);

    svc.trackTask("s1", SENTENCE, STEPS);
    svc.finishTask("s1", "completed", out);
    expect(out.events.at(-1)?.text).toBe(LEARN_QUESTION);
    expect(await svc.reply("s1", "yok", out)).toBe("declined");
    expect(svc.list()).toEqual([]);
    expect(out.events.at(-1)).toMatchObject({ text: "Tamam abi, öğrenmedim." });
  });

  test("tarif eşleşince parametre yerleşir; başarılı çalışma sayacı artırır; başarısızda 'Tarif tutmadı abi'", () => {
    const store = new WorkflowStore(tmpFile());
    const w = seedWorkflow(store);
    const svc = new WorkflowService(store, { now: () => new Date(9000) });
    const out = io();

    const m = svc.match("Deneme alanına köpekler yaz ve Yenile düğmesine bas")!;
    expect(m.workflow.id).toBe(w.id);
    expect(m.steps[0]).toEqual({ action: "type_element", query: "Deneme", text: "köpekler" });

    svc.trackTask("s1", "Deneme alanına köpekler yaz ve Yenile düğmesine bas", m.steps, w.id);
    svc.finishTask("s1", "completed", out);
    expect(store.get(w.id)!.runCount).toBe(1);
    expect(store.get(w.id)!.lastUsedAt).toBe(9000);
    expect(out.events).toEqual([]);

    svc.trackTask("s1", "Deneme alanına köpekler yaz ve Yenile düğmesine bas", m.steps, w.id);
    svc.finishTask("s1", "failed", out);
    expect(out.events.at(-1)).toEqual({ text: RECIPE_FAILED, kind: "deny" });
  });

  test("unutma: şablon veya somut cümleyle eşleşen tarifi onayla siler; bilinmeyen tarif söylenir", async () => {
    const store = new WorkflowStore(tmpFile());
    seedWorkflow(store);
    const svc = new WorkflowService(store);
    const out = io();

    expect(svc.requestForget("s1", "hava nasıl", out)).toBe(false);
    expect(svc.requestForget("s1", "şunu unut: Deneme alanına {metin} yaz ve Yenile düğmesine bas", out)).toBe(true);
    expect(out.events.at(-1)).toMatchObject({ kind: "confirm" });
    expect(out.events.at(-1)?.text).toContain("Deneme alanına {metin} yaz ve Yenile düğmesine bas");
    expect(await svc.reply("s1", "evet", out)).toBe("forgotten");
    expect(store.list()).toEqual([]);
    expect(out.events.at(-1)?.text).toBe("Unuttum abi: Deneme alanına {metin} yaz ve Yenile düğmesine bas");

    expect(svc.requestForget("s1", "şunu unut: olmayan tarif", out)).toBe(true);
    expect(out.events.at(-1)).toEqual({ text: "Öyle bir tarif bilmiyorum abi.", kind: "deny" });
  });

  test("listeleme: boşken ve dolu iken Türkçe cevap", () => {
    const store = new WorkflowStore(tmpFile());
    const svc = new WorkflowService(store);
    const out = io();
    expect(svc.listIntent("s1", "neler öğrendin", out)).toBe(true);
    expect(out.events.at(-1)?.text).toBe("Henüz bir tarif öğrenmedim abi.");

    seedWorkflow(store);
    svc.listIntent("s1", "tarifleri say", out);
    expect(out.events.at(-1)?.text).toBe(
      "Öğrendiğim tarifler:\n1) Deneme alanına {metin} yaz ve Yenile düğmesine bas",
    );
    expect(svc.listIntent("s1", "hava nasıl", out)).toBe(false);
  });

  test("remove: tarifi siler ve aynı tarife bakan bekleyen unutma onayını düşürür", async () => {
    const store = new WorkflowStore(tmpFile());
    const w = seedWorkflow(store);
    const svc = new WorkflowService(store);
    const out = io();
    expect(svc.remove("yok")).toBe(false);
    expect(svc.list()).toHaveLength(1);

    svc.requestForget("s1", "şunu unut: Deneme alanına {metin} yaz ve Yenile düğmesine bas", out);
    expect(svc.remove(w.id)).toBe(true);
    expect(svc.list()).toEqual([]);
    expect(await svc.reply("s1", "evet", out)).toBeNull();
  });
});

async function freePort(): Promise<number> {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
  const port = s.port;
  s.stop(true);
  return port;
}

describe("workflows — daemon uçtan uca: öğren, tekrar oynat, listele, unut", () => {
  test("başarılı zincir öğrenilir; farklı parametreyle model olmadan tekrar çalışır; metin diske yazılmaz", async () => {
    const helpers = mkdtempSync(join(tmpdir(), "yaren-wf-helpers-"));
    writeFileSync(
      join(helpers, "atspi_guide.py"),
      `
const args = process.argv.slice(2);
const ti = args.indexOf("--text");
const text = ti >= 0 ? args[ti + 1] : "";
const ni = args.indexOf("--name");
const name = ni >= 0 ? args[ni + 1] : "Deneme";
if (args.includes("--type")) {
  console.log(JSON.stringify({ ok: true, found: true, name, role: "entry", written: true, verified: true, actual: text }));
  process.exit(0);
}
console.log(JSON.stringify({ ok: true, found: false }));
`,
    );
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
        YAREN_SCHEDULER: "0",
        YAREN_VOICE_PREWARM: "0",
      },
    });
    const stepTexts = (events: { ev: string; data: any }[]) =>
      events.filter((e) => e.ev === "step").map((e) => e.data.text as string);
    try {
      const session = await (await post(d.base, "/sessions", { title: "tarif" })).json();
      const sid = session.session.id;

      // 1) Birleşik cümle: type + guide zinciri; type onayı sonrası biter → öğrenme sorusu gelir.
      const first = await readSse(
        await post(d.base, "/chat/stream", { session: sid, text: 'Deneme alanına kediler yaz ve "Yenile" nerede' }),
      );
      const firstSteps = stepTexts(first);
      expect(firstSteps).toContain('2 adım abi: 1) Deneme alanına "kediler" yaz 2) Yenile nerede');
      expect(firstSteps.some((t) => t.includes("'Deneme' alanındaki içindekini silip 'kediler' yazayım mı abi?"))).toBe(true);
      expect(firstSteps.some((t) => t === LEARN_QUESTION)).toBe(false);

      const done = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "yaz" }));
      const doneSteps = stepTexts(done);
      expect(doneSteps).toContain("2. adım tamam abi");
      expect(doneSteps).toContain(LEARN_QUESTION);
      expect(await (await fetch(`${d.base}/task/pending`)).json()).toEqual({ pending: 0 });

      // 2) "öğren" → tarif kaydedilir; gerçek metin ("kediler") diske yazılmaz.
      const learned = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "öğren" }));
      expect(stepTexts(learned)).toContain('Öğrendim abi: Deneme alanına {metin} yaz ve "Yenile" nerede');
      const wfFile = join(d.data, "workflows.json");
      expect(existsSync(wfFile)).toBe(true);
      const raw = readFileSync(wfFile, "utf8");
      expect(raw).toContain("{metin}");
      expect(raw).not.toContain("kediler");
      const listed = await (await fetch(`${d.base}/workflows`)).json();
      expect(listed.workflows).toHaveLength(1);

      // 3) Farklı parametreyle aynı cümle: model yok; tarif eşleşir ve yeni metinle sorar.
      const replay = await readSse(
        await post(d.base, "/chat/stream", { session: sid, text: 'Deneme alanına köpekler yaz ve "Yenile" nerede' }),
      );
      const replaySteps = stepTexts(replay);
      expect(replay.some((e) => e.ev === "no_model")).toBe(false);
      expect(replaySteps).toContain('Bunu biliyorum abi. 2 adım abi: 1) Deneme alanına "köpekler" yaz 2) Yenile nerede');
      expect(replaySteps.some((t) => t.includes("'köpekler' yazayım mı abi?"))).toBe(true);
      const replayDone = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "yaz" }));
      expect(stepTexts(replayDone)).toContain("2. adım tamam abi");
      expect(stepTexts(replayDone)).not.toContain(LEARN_QUESTION);

      // 4) Listele ve unut.
      const list = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "neler öğrendin" }));
      expect(stepTexts(list).some((t) => t.includes('1) Deneme alanına {metin} yaz ve "Yenile" nerede'))).toBe(true);

      const askForget = await readSse(
        await post(d.base, "/chat/stream", { session: sid, text: 'şunu unut: Deneme alanına {metin} yaz ve "Yenile" nerede' }),
      );
      expect(stepTexts(askForget).some((t) => t.includes("Şunu unutayım mı abi:"))).toBe(true);
      const forgot = await readSse(await post(d.base, "/chat/stream", { session: sid, text: "evet" }));
      expect(stepTexts(forgot).some((t) => t.startsWith("Unuttum abi:"))).toBe(true);
      expect((await (await fetch(`${d.base}/workflows`)).json()).workflows).toEqual([]);
    } finally {
      await d.stop();
    }
  }, 40000);

  test("DELETE /workflows/:id tarifi siler; olmayan id 404 'Tarif yok' döner", async () => {
    const helpers = mkdtempSync(join(tmpdir(), "yaren-wf-del-helpers-"));
    writeFileSync(
      join(helpers, "atspi_guide.py"),
      `
const args = process.argv.slice(2);
const ti = args.indexOf("--text");
const text = ti >= 0 ? args[ti + 1] : "";
console.log(JSON.stringify({ ok: true, found: true, name: "Deneme", role: "entry", written: true, verified: true, actual: text }));
`,
    );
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
        YAREN_SCHEDULER: "0",
        YAREN_VOICE_PREWARM: "0",
      },
    });
    try {
      const session = await (await post(d.base, "/sessions", { title: "sil" })).json();
      const sid = session.session.id;
      await readSse(await post(d.base, "/chat/stream", { session: sid, text: 'Deneme alanına kediler yaz ve "Yenile" nerede' }));
      await readSse(await post(d.base, "/chat/stream", { session: sid, text: "yaz" }));
      await readSse(await post(d.base, "/chat/stream", { session: sid, text: "öğren" }));

      const listed = await (await fetch(`${d.base}/workflows`)).json();
      expect(listed.workflows).toHaveLength(1);
      const id = listed.workflows[0].id as string;

      const del = await fetch(`${d.base}/workflows/${id}`, { method: "DELETE" });
      expect(del.status).toBe(200);
      expect(await del.json()).toEqual({ ok: true });
      expect((await (await fetch(`${d.base}/workflows`)).json()).workflows).toEqual([]);

      const again = await fetch(`${d.base}/workflows/${id}`, { method: "DELETE" });
      expect(again.status).toBe(404);
      expect(await again.json()).toEqual({ error: "Tarif yok" });
    } finally {
      await d.stop();
    }
  }, 40000);
});
