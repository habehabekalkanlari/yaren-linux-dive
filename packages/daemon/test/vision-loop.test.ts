import { describe, expect, test } from "bun:test";
import { planClick, planMouseMove, planScroll, planType, type InputPlan } from "../src/desktop";
import {
  DEFAULT_MAX_ROUNDS,
  parseVisionStep,
  stepPlans,
  visionLoop,
  visionPrompt,
  type VisionFrame,
  type VisionStep,
} from "../src/vision-loop";

/* ------------------------------ sahte capture / sahte provider ------------------------------ */

const FRAME: VisionFrame = { base64: "S0FQVEVES0FSRQ==", mime: "image/png", width: 1280, height: 720 };

/** Her turda bir kare döndüren sahte yakalama; kaç kez çağrıldığını sayar. */
function fakeCapture(failing = false) {
  const calls: number[] = [];
  return {
    calls,
    capture: async (): Promise<VisionFrame> => {
      calls.push(calls.length + 1);
      if (failing) throw new Error("ekran alınamadı");
      return FRAME;
    },
  };
}

/** Sırayla verilen JSON yanıtlarını döndüren sahte model. */
function fakeModel(replies: (string | Error)[]) {
  const seen: { prompt: string; image: string; mime: string }[] = [];
  return {
    seen,
    ask: async (r: { prompt: string; image: string; mime: string }) => {
      seen.push({ prompt: r.prompt, image: r.image, mime: r.mime });
      const next = replies[Math.min(seen.length - 1, replies.length - 1)];
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

const json = (o: unknown) => JSON.stringify(o);

/* ------------------------------ strict JSON adım şeması ------------------------------ */

describe("parseVisionStep: strict JSON adım şeması", () => {
  test("click / type / scroll / done kabul edilir", () => {
    expect(parseVisionStep(json({ action: "click", x: 100, y: 250 }))).toEqual({ action: "click", x: 100, y: 250 });
    expect(parseVisionStep(json({ action: "type", text: "merhaba" }))).toEqual({ action: "type", text: "merhaba" });
    expect(parseVisionStep(json({ action: "scroll", dy: -300 }))).toEqual({ action: "scroll", dy: -300 });
    expect(parseVisionStep(json({ action: "done", answer: "bitti" }))).toEqual({ action: "done", answer: "bitti" });
  });

  test("bilinmeyen eylem ve bozuk JSON reddedilir (uydurma adım yok)", () => {
    expect(parseVisionStep(json({ action: "exec", command: "rm -rf /" }))).toBeNull();
    expect(parseVisionStep(json({ action: "press", key: "Return" }))).toBeNull();
    expect(parseVisionStep("```json\n{action:click}\n```")).toBeNull();
    expect(parseVisionStep("")).toBeNull();
  });

  test("x/y 0..1000 dışındaysa reddedilir; eksik koordinat yok", () => {
    expect(parseVisionStep(json({ action: "click", x: 1001, y: 500 }))).toBeNull();
    expect(parseVisionStep(json({ action: "click", x: -1, y: 500 }))).toBeNull();
    expect(parseVisionStep(json({ action: "click", x: "100", y: 500 }))).toBeNull();
    expect(parseVisionStep(json({ action: "click", y: 500 }))).toBeNull();
    expect(parseVisionStep(json({ action: "click", x: 0, y: 1000 }))).toEqual({ action: "click", x: 0, y: 1000 });
  });

  test("boş/aşırı uzun metin ve geçersiz dy reddedilir", () => {
    expect(parseVisionStep(json({ action: "type", text: "" }))).toBeNull();
    expect(parseVisionStep(json({ action: "type", text: "a".repeat(5001) }))).toBeNull();
    expect(parseVisionStep(json({ action: "scroll" }))).toBeNull();
    expect(parseVisionStep(json({ action: "scroll", dy: Number.NaN }))).toBeNull();
  });
});

/* ------------------------------ adım → plan ------------------------------ */

describe("stepPlans: 0..1000 adımı → sürücü planı", () => {
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };

  test("click 0..1000 → mantıksal piksel; plan FİZİKSEL (ölçekle çarpılır)", () => {
    const plans = stepPlans({ action: "click", x: 500, y: 500 }, { bounds, scale: 2 });
    expect(plans.map((p) => p.kind)).toEqual(["move", "click"]);
    const move = plans[0] as Extract<InputPlan, { kind: "move" }>;
    expect(move).toMatchObject({ x: 1920, y: 1080 }); // 960,540 mantıksal × 2
  });

  test("type ve scroll planı; scroll piksel cinsinden dy taşır", () => {
    expect(stepPlans({ action: "type", text: "abc" }, { bounds, scale: 1 })).toEqual([planType("abc")]);
    const scroll = stepPlans({ action: "scroll", dy: -300 }, { bounds, scale: 1 });
    expect(scroll).toEqual(planScroll(-300));
  });

  test("done için plan yok", () => {
    expect(stepPlans({ action: "done" }, { bounds, scale: 1 })).toEqual([]);
  });
});

/* ------------------------------ planScroll (desktop.ts) ------------------------------ */

describe("planScroll: mevcut planlar değişmedi", () => {
  test("scroll planı ayrı bir tür; move/click/type aynı kalır", () => {
    expect(planMouseMove(10, 20)).toMatchObject({ kind: "move", x: 10, y: 20 });
    expect(planClick("left")).toEqual([{ kind: "click", button: "left", description: "sol tıklama" }]);
    expect(planType("ab")).toMatchObject({ kind: "type", text: "ab" });
    expect(planScroll(250)).toEqual([{ kind: "scroll", dy: 250, description: expect.any(String) }]);
  });

  test("scroll + konum verilirse önce hareket planı eklenir", () => {
    const plans = planScroll(-100, 300, 400);
    expect(plans.map((p) => p.kind)).toEqual(["move", "scroll"]);
  });
});

/* ------------------------------ döngü ------------------------------ */

const bounds = { x: 0, y: 0, width: 1920, height: 1080 };

function loop(opts: {
  replies: (string | Error)[];
  approve?: (s: VisionStep) => Promise<boolean>;
  apply?: (plans: InputPlan[]) => Promise<void>;
  rounds?: number;
  capture?: () => Promise<VisionFrame>;
  signal?: AbortSignal;
  enabled?: boolean;
}) {
  const cap = fakeCapture();
  const model = fakeModel(opts.replies);
  const applied: string[] = [];
  const approvals: string[] = [];
  const r = visionLoop({
    enabled: opts.enabled ?? true,
    capture: opts.capture ?? cap.capture,
    ask: model.ask,
    bounds,
    scale: 1,
    maxRounds: opts.rounds,
    signal: opts.signal,
    approve: async (s) => {
      approvals.push(s.action);
      return opts.approve ? opts.approve(s) : true;
    },
    apply: async (plans) => {
      applied.push(plans.map((p) => p.kind).join("+"));
      if (opts.apply) await opts.apply(plans);
    },
  });
  return { result: r, cap, model, applied, approvals };
}

describe("visionLoop: capture → model → doğrula → onay → uygula → yeni kare", () => {
  test("mutlu yol: iki adım sonra done; her turda yeni kare istenir", async () => {
    const { result, cap, model, applied } = await loop({
      replies: [
        json({ action: "click", x: 100, y: 200 }),
        json({ action: "type", text: "merhaba" }),
        json({ action: "done", answer: "tamam" }),
      ],
    });
    expect(await result).toMatchObject({ ok: true, reason: "done", rounds: 3, answer: "tamam" });
    expect(applied).toEqual(["move+click", "type"]);
    expect(cap.calls).toHaveLength(3); // done turunda da kare alındı (ekranı görmeden bitirmez)
    expect(model.seen[0].image).toBe(FRAME.base64);
    expect(model.seen[0].mime).toBe(FRAME.mime);
    expect(model.seen[0].prompt).toContain("0..1000");
  });

  test("onay kancası adım başına sorulur; reddedilirse hiçbir şey uygulanmaz", async () => {
    const { result, applied, approvals } = await loop({
      replies: [json({ action: "click", x: 10, y: 10 }), json({ action: "done" })],
      approve: async () => false,
    });
    expect(await result).toMatchObject({ ok: false, reason: "denied" });
    expect(applied).toEqual([]);
    expect(approvals).toEqual(["click"]);
  });

  test("onay kancası bağlı değilse hiçbir adım uygulanmaz (adım 4 bağlayacak)", async () => {
    const cap = fakeCapture();
    const model = fakeModel([json({ action: "click", x: 10, y: 10 })]);
    const applied: string[] = [];
    const r = await visionLoop({
      enabled: true,
      capture: cap.capture,
      ask: model.ask,
      bounds,
      scale: 1,
      apply: async (p) => void applied.push(p.map((x) => x.kind).join("+")),
    });
    expect(r).toMatchObject({ ok: false, reason: "denied" });
    expect(applied).toEqual([]);
  });

  test(`maxRounds=${DEFAULT_MAX_ROUNDS}: tur biterse long_pause ile durur`, async () => {
    // Adımlar BİRBİRİNDEN FARKLI olmalı: aynısı tekrarlanırsa döngü zaten stuck ile durur.
    const { result, applied } = await loop({
      replies: [json({ action: "scroll", dy: 100 }), json({ action: "scroll", dy: 200 }), json({ action: "scroll", dy: 300 })],
      rounds: 3,
    });
    const r = await result;
    expect(r).toMatchObject({ ok: false, reason: "max_rounds", rounds: 3 });
    expect(applied).toHaveLength(3);
  });

  test("aynı adım tekrarında stuck: ikinci kez AYNI adım uygulanmaz", async () => {
    const { result, applied } = await loop({
      replies: [json({ action: "click", x: 100, y: 200 }), json({ action: "click", x: 100, y: 200 })],
    });
    const r = await result;
    expect(r).toMatchObject({ ok: false, reason: "stuck" });
    expect(applied).toEqual(["move+click"]); // tekrar uygulanmadı
  });

  test("A-B-A döngüsü 3 tekrarda stuck olur", async () => {
    const { result } = await loop({
      replies: [
        json({ action: "click", x: 100, y: 200 }),
        json({ action: "click", x: 300, y: 400 }),
        json({ action: "click", x: 100, y: 200 }),
      ],
      rounds: 10,
    });
    expect(await result).toMatchObject({ ok: false, reason: "stuck" });
  });

  test("3 başarısız adımda durur (sessiz tekrar yok)", async () => {
    let n = 0;
    const { result, applied } = await loop({
      replies: [json({ action: "click", x: 1, y: 1 }), json({ action: "click", x: 2, y: 2 }), json({ action: "click", x: 3, y: 3 })],
      rounds: 10,
      apply: async () => {
        n++;
        throw new Error("sürücü hatası");
      },
    });
    const r = await result;
    expect(r).toMatchObject({ ok: false, reason: "failed" });
    expect(n).toBe(3);
    expect(applied).toHaveLength(3);
  });

  test("kullanıcı devralırsa durur (borrow TAKE_CONTROL)", async () => {
    const { result } = await loop({
      replies: [json({ action: "click", x: 100, y: 200 }), json({ action: "click", x: 300, y: 400 })],
      apply: async () => {
        throw new Error("Paused · You took control");
      },
    });
    expect(await result).toMatchObject({ ok: false, reason: "user_control" });
  });

  test("bozuk model yanıtı: tek düzeltme istenir, olmazsa invalid_plan", async () => {
    const { result, model, applied } = await loop({
      replies: ["bu JSON değil", "yine değil"],
    });
    const r = await result;
    expect(r).toMatchObject({ ok: false, reason: "invalid_plan" });
    expect(applied).toEqual([]);
    expect(model.seen).toHaveLength(2);
    expect(model.seen[1].prompt).toContain("düzelt");
  });

  test("bozuk yanıttan sonra düzeltilmiş adım kabul edilir", async () => {
    const { result, applied } = await loop({
      replies: ["{bozuk", json({ action: "type", text: "selam" }), json({ action: "done" })],
    });
    expect(await result).toMatchObject({ ok: true, reason: "done" });
    expect(applied).toEqual(["type"]);
  });

  test("ekran alınamazsa capture_failed (uydurma yok)", async () => {
    const { capture } = fakeCapture(true);
    const model = fakeModel([json({ action: "done" })]);
    const r = await visionLoop({ enabled: true, capture, ask: model.ask, bounds, scale: 1, apply: async () => {} });
    expect(r).toMatchObject({ ok: false, reason: "capture_failed" });
    expect(model.seen).toHaveLength(0);
  });

  test("adım sonrası ekran değişimi beklenirken süre dolarsa koşu capture_failed ile bitmez; ikinci tur planlanır ve type uygulanır", async () => {
    const applied: string[] = [];
    let n = 0;
    const r = await visionLoop({
      enabled: true,
      // Ekran hiç değişmez (hep aynı kare); adım sonrası kare zaman aşımına uğrar.
      capture: async () => {
        n++;
        if (n === 2) throw new Error("Ekran değişimi zaman aşımı");
        return FRAME;
      },
      ask: fakeModel([
        json({ action: "click", x: 100, y: 200 }),
        json({ action: "type", text: "merhaba" }),
        json({ action: "done", answer: "tamam" }),
      ]).ask,
      bounds,
      scale: 1,
      maxRounds: 3,
      approve: async () => true,
      sameScreen: async () => true,
      apply: async (plans) => void applied.push(plans.map((p) => p.kind).join("+")),
    });
    expect(r).toMatchObject({ ok: true, reason: "done", rounds: 3 });
    expect(applied).toEqual(["type"]); // click atlandı, ikinci turda type uygulandı
  });

  test("provider hatası da net durur (sessiz düşüş yok)", async () => {
    const { result } = await loop({ replies: [new Error("bağlantı reddedildi")] });
    expect(await result).toMatchObject({ ok: false, reason: "model_error" });
  });

  test("durdurma sinyali: aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const { result, applied } = await loop({ replies: [json({ action: "click", x: 1, y: 1 })], signal: ac.signal });
    expect(await result).toMatchObject({ ok: false, reason: "aborted" });
    expect(applied).toEqual([]);
  });

  test("varsayılan kapalı: enabled=false hiçbir şey yapmaz", async () => {
    const cap = fakeCapture();
    const model = fakeModel([json({ action: "done" })]);
    const r = await visionLoop({ enabled: false, capture: cap.capture, ask: model.ask, bounds, scale: 1, apply: async () => {} });
    expect(r).toMatchObject({ ok: false, reason: "disabled" });
    expect(cap.calls).toHaveLength(0);
    expect(model.seen).toHaveLength(0);
  });
});

describe("visionPrompt: model sözleşmesi", () => {
  test("0..1000, tek adım, izinli eylemler ve JSON şeması yazılı", () => {
    const p = visionPrompt({ goal: "Kapat düğmesine bas", width: 1920, height: 1080 });
    expect(p).toContain("0..1000");
    expect(p).toContain("click");
    expect(p).toContain("type");
    expect(p).toContain("scroll");
    expect(p).toContain("done");
    expect(p).toContain("Kapat düğmesine bas");
    expect(p).toContain("1920x1080");
  });

  test("geçmiş adımlar prompta numaralı eklenir; geçmiş boşken satır çıkmaz", () => {
    const empty = visionPrompt({ goal: "devam et", width: 1280, height: 720 });
    expect(empty).not.toContain("Şimdiye kadar uygulanan adımlar");
    expect(empty).not.toContain("Uygulanmış adımı tekrarlama");

    const withHistory = visionPrompt({
      goal: "devam et",
      width: 1280,
      height: 720,
      trail: ["click:850:400", "type:merhaba"],
    });
    expect(withHistory).toContain("Şimdiye kadar uygulanan adımlar: 1) click:850:400 2) type:merhaba");
    expect(withHistory).toContain("Uygulanmış adımı tekrarlama, hedefin sıradaki adımına geç");
  });
});

describe("visionLoop: trail prompta taşınır", () => {
  test("ikinci tur promptunda birinci adım görünür, ilk turda görünmez", async () => {
    const { result, model } = await loop({
      replies: [
        json({ action: "click", x: 850, y: 400 }),
        json({ action: "type", text: "merhaba" }),
        json({ action: "done", answer: "tamam" }),
      ],
    });
    expect(await result).toMatchObject({ ok: true, reason: "done" });
    expect(model.seen[0].prompt).not.toContain("Şimdiye kadar uygulanan adımlar");
    expect(model.seen[1].prompt).toContain("Şimdiye kadar uygulanan adımlar: 1) click:850:400");
    expect(model.seen[1].prompt).toContain("Uygulanmış adımı tekrarlama, hedefin sıradaki adımına geç");
    expect(model.seen[2].prompt).toContain("1) click:850:400 2) type:merhaba");
  });
});
