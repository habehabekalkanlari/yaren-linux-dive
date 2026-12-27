import { planScroll, planType, type InputPlan } from "./desktop";
import { gridPoint, type Bounds } from "./hypr-input";

/**
 * Provider-bağımsız vision döngüsü (OpenSky `local-vision.js` iskeletinin TS çevirisi).
 *
 * Tek tur: kare al → modele gönder → strict JSON adımını doğrula → ONAY KANCASI → sürücüyle uygula → yeni kare.
 *
 * Kasıtlı sınırlar:
 *  - Ağ/model katmanı enjekte edilir (`ask`): bu modül sağlayıcı bilmez, yalnızca istem/yanıt sözleşmesini bilir.
 *  - Onay kancası (`approve`) VERİLMEZSE hiçbir adım uygulanmaz (`denied`). Onay/risk katmanı ayrı iştir (adım 4);
 *    burası yalnızca kancayı bırakır — model asla kendi kendine onay veremez.
 *  - Yakalama da enjekte edilir; testlerde sahte, üretimde `captureScreenForModel`.
 *  - Uydurma yok: kare alınamazsa, model yanıtı şemaya uymazsa ya da sürücü hata verirse döngü AÇIK sebeple durur.
 */

/** Model koordinat uzayı: 0..1000 (OpenSky `commands.js` şeması). */
export const GRID_MAX = 1000;
/** Bir konuşma turunda en fazla kaç model/kare turu (OpenSky `commands.js:maxRounds`). */
export const DEFAULT_MAX_ROUNDS = 20;
/** Üst üste kaç başarısız adımdan sonra durulur. */
export const MAX_FAILED_STEPS = 3;
/** Onay beklerken ekran üst üste bu kadar değişirse döngü durur (adım asla replay edilmez). */
export const MAX_STALE = 3;
/** Yazma metninin üst sınırı (şişmiş/kötü niyetli plana karşı). */
export const MAX_TYPE_LENGTH = 5000;
/** Kaydırma mesafesi sınırı (piksel). */
export const MAX_SCROLL = 3000;

export type VisionStep =
  | { action: "click"; x: number; y: number }
  | { action: "type"; text: string }
  | { action: "scroll"; dy: number }
  | { action: "done"; answer?: string };

export type VisionFrame = { base64: string; mime: string; width: number; height: number };

export type VisionResult = {
  ok: boolean;
  reason:
    | "done"
    | "disabled"
    | "aborted"
    | "max_rounds"
    | "stuck"
    | "failed"
    | "denied"
    | "invalid_plan"
    | "capture_failed"
    | "model_error"
    | "user_control"
    | "screen_changed";
  rounds: number;
  message: string;
  answer?: string;
  /** Uygulanan adımların insan okunur günlüğü (audit/UI için). */
  trail: string[];
};

const grid = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= GRID_MAX ? Math.round(v) : null;

/**
 * Model yanıtını strict şemaya göre doğrular. Geçersizse `null` — kısmi/tahmini adım ÜRETİLMEZ.
 * Kabul: `{action:"click",x,y}`, `{action:"type",text}`, `{action:"scroll",dy}`, `{action:"done",answer?}`.
 * `x`/`y` 0..1000 tamsayı; başka hiçbir eylem (exec, press, open…) kabul edilmez.
 */
export function parseVisionStep(raw: string): VisionStep | null {
  const text = (raw ?? "").trim();
  if (!text.startsWith("{")) return null; // ```json blokları, düz metin, boş yanıt → red
  let o: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (o.action) {
    case "click": {
      const x = grid(o.x);
      const y = grid(o.y);
      return x === null || y === null ? null : { action: "click", x, y };
    }
    case "type": {
      const t = typeof o.text === "string" ? o.text : null;
      if (!t || t.length === 0 || t.length > MAX_TYPE_LENGTH) return null;
      return { action: "type", text: t };
    }
    case "scroll": {
      const dy = typeof o.dy === "number" && Number.isFinite(o.dy) ? Math.round(o.dy) : null;
      if (dy === null || dy === 0 || Math.abs(dy) > MAX_SCROLL) return null;
      return { action: "scroll", dy };
    }
    case "done": {
      const answer = typeof o.answer === "string" ? o.answer.slice(0, 2000) : undefined;
      return answer ? { action: "done", answer } : { action: "done" };
    }
    default:
      return null;
  }
}

/**
 * Adımı sürücü planına çevirir. Koordinat 0..1000 → monitörün MANTIKSAL pikseli (`gridPoint`),
 * sonra plan sözleşmesi gereği × ölçek → FİZİKSEL piksel (actions.ts:runInput aynı sözleşmeyi kullanır).
 */
export function stepPlans(step: VisionStep, opts: { bounds: Bounds; scale: number }): InputPlan[] {
  const scale = opts.scale > 0 ? opts.scale : 1;
  if (step.action === "click") {
    const p = gridPoint(opts.bounds, { x: step.x, y: step.y });
    return [{ kind: "move", x: Math.round(p.x * scale), y: Math.round(p.y * scale), description: `Fare → (${p.x}, ${p.y})` }, {
      kind: "click",
      button: "left",
      description: "sol tıklama",
    }];
  }
  if (step.action === "type") return [planType(step.text)];
  if (step.action === "scroll") return planScroll(step.dy);
  return [];
}

/** Model için tek adım sözleşmesi. Görüntü ekte gider; metin Türkçe ve kısa tutulur. */
export function visionPrompt(o: { goal: string; width: number; height: number; trail?: string[] }): string {
  const history = (o.trail ?? []).filter(Boolean);
  const lines = [
    "Ekrandaki hedefe ulaşmak için SIRADAKİ TEK adımı ver.",
    `Hedef: ${o.goal}`,
    `Ekran: ${o.width}x${o.height} mantıksal piksel. Koordinatlar 0..1000 normalize: x=0 sol, x=1000 sağ, y=0 üst, y=1000 alt.`,
  ];
  if (history.length > 0) {
    lines.push(`Şimdiye kadar uygulanan adımlar: ${history.map((s, i) => `${i + 1}) ${s}`).join(" ")}`);
  }
  lines.push(
    "Yanıtın YALNIZCA şu JSON nesnelerinden biri olsun, başka metin yazma:",
    '{"action":"click","x":500,"y":250}',
    '{"action":"type","text":"merhaba"}',
    '{"action":"scroll","dy":-300}',
    '{"action":"done","answer":"kısa sonuç"}',
    "Kurallar: tek adım ver, koordinatı 0..1000 aralığında tamsayı yaz, ekranda görmediğin bir öğeye tıklama." +
      (history.length > 0 ? " Uygulanmış adımı tekrarlama, hedefin sıradaki adımına geç." : ""),
    "İş bittiyse veya yapamıyorsan {\"action\":\"done\"} döndür. Emin değilsen tıklama; done döndür.",
  );
  return lines.join("\n");
}

/** Adımın kimliği: aynı adımın tekrarını (stuck) tespit etmek için. */
function stepKey(s: VisionStep): string {
  if (s.action === "click") return `click:${s.x}:${s.y}`;
  if (s.action === "type") return `type:${s.text}`;
  if (s.action === "scroll") return `scroll:${s.dy}`;
  return "done";
}

export type VisionLoopOpts = {
  /** Vision döngüsü varsayılan KAPALI: açıkça açılmadan tek kare bile alınmaz. */
  enabled: boolean;
  goal?: string;
  capture: () => Promise<VisionFrame>;
  /** Sağlayıcı çağrısı: prompt + görüntü → modelin ham metni. */
  ask: (req: { prompt: string; image: string; mime: string }) => Promise<string>;
  bounds: Bounds;
  scale: number;
  maxRounds?: number;
  signal?: AbortSignal;
  /** Adım onay kancası. Verilmezse hiçbir adım uygulanmaz — adım 4 buraya bağlanır. */
  approve?: (step: VisionStep) => Promise<boolean>;
  /** Adımı uygular (üretimde actions.ts:runInput → hypr-input / execInput). */
  apply: (plans: InputPlan[], step: VisionStep) => Promise<void>;
  /**
   * Onaydan SONRA ekran hâlâ aynı mı? Verilirse her onaylanan adım için yeni kare alınır ve
   * karşılaştırılır (`screen-diff:compareFrames` üretim bağlamasında, testte sahte).
   * Verilmezse karşılaştırma yapılmaz (eski davranış).
   * Değişmişse adım UYGULANMAZ, tur yeni kareyle sürer; üst üste `MAX_STALE` kez değişirse durulur.
   */
  sameScreen?: (prev: VisionFrame, next: VisionFrame, step?: VisionStep) => boolean | Promise<boolean>;
  /** Tur ilerlemesi için gözlemci (UI/audit). */
  onStep?: (e: { round: number; step: VisionStep; trail: string[] }) => void;
};

/** Kullanıcının devraldığını bildiren sürücü hatası (Pointer.borrow). */
function isUserControl(e: unknown): boolean {
  return /took control|Paused · You took control/i.test(String((e as Error)?.message ?? e));
}

/**
 * Vision döngüsü. Durma sebepleri açık döner; hiçbir adım sessizce yutulmaz veya tekrarlanmaz.
 * Sıra: enabled kapısı → kare → model → şema (1 düzeltme hakkı) → onay → uygula → stuck/başarısızlık sayacı.
 */
export async function visionLoop(opts: VisionLoopOpts): Promise<VisionResult> {
  const trail: string[] = [];
  const base = { rounds: 0, trail };
  const appliedSteps: string[] = []; // modele geçmiş olarak verilen uygulanmış adımlar
  if (!opts.enabled) return { ...base, ok: false, reason: "disabled", message: "Vision döngüsü kapalı" };
  const maxRounds = Math.max(1, opts.maxRounds ?? DEFAULT_MAX_ROUNDS);
  const goal = opts.goal ?? "";

  const seen = new Map<string, number>(); // adım → kaçıncı kez görüldü
  let failures = 0;
  let stale = 0; // onay beklerken ekranın art arda değişme sayısı
  let corrections = 0;
  let rounds = 0;

  while (rounds < maxRounds) {
    if (opts.signal?.aborted) return { ...base, rounds, ok: false, reason: "aborted", message: "Durduruldu" };

    // 1) Kare: alınamazsa uydurma yok.
    let frame: VisionFrame;
    try {
      frame = await opts.capture();
    } catch (e) {
      return { ...base, rounds, ok: false, reason: "capture_failed", message: `Ekran alınamadı: ${(e as Error).message}` };
    }

    // 2) Model.
    const promptBase = visionPrompt({ goal, width: frame.width, height: frame.height, trail: appliedSteps });
    let raw: string;
    try {
      raw = await opts.ask({ prompt: promptBase, image: frame.base64, mime: frame.mime });
    } catch (e) {
      return { ...base, rounds, ok: false, reason: "model_error", message: `Model hatası: ${(e as Error).message}` };
    }

    // 3) Şema: en fazla BİR düzeltme istemi (OpenSky `InvalidPlan`).
    let step = parseVisionStep(raw);
    if (!step && corrections === 0) {
      corrections++;
      try {
        raw = await opts.ask({
          prompt: `${promptBase}\n\nÖnceki yanıtın şemaya uymadı. Yanıtı düzelt: YALNIZCA izinli JSON nesnesi yaz, başka hiçbir metin ekleme. Görüntü ekte.`,
          image: frame.base64,
          mime: frame.mime,
        });
      } catch (e) {
        return { ...base, rounds, ok: false, reason: "model_error", message: `Model hatası: ${(e as Error).message}` };
      }
      step = parseVisionStep(raw);
    }
    if (!step) {
      return { ...base, rounds, ok: false, reason: "invalid_plan", message: "Model geçerli tek adım üretmedi" };
    }
    rounds++;

    // 4) Bitti.
    if (step.action === "done") {
      return { ...base, rounds, ok: true, reason: "done", message: step.answer ?? "Tamamlandı", answer: step.answer };
    }

    // 5) Stuck: aynı adım ikinci kez gelirse UYGULAMADAN dur (tekrar denemek durumu düzeltmez).
    const key = stepKey(step);
    if (seen.has(key)) {
      return { ...base, rounds, ok: false, reason: "stuck", message: "Aynı adım tekrarlandı; durduruldu (görünür etki yok)" };
    }
    seen.set(key, rounds);

    // 6) Onay kapısı: kanca yoksa hiçbir şey uygulanmaz.
    if (!opts.approve) {
      return { ...base, rounds, ok: false, reason: "denied", message: "Onay katmanı bağlı değil; adım uygulanmadı" };
    }
    let approved = false;
    try {
      approved = await opts.approve(step);
    } catch (e) {
      return { ...base, rounds, ok: false, reason: "denied", message: `Onay alınamadı: ${(e as Error).message}` };
    }
    if (!approved) return { ...base, rounds, ok: false, reason: "denied", message: "Kullanıcı adımı onaylamadı" };

    // 7) Onaydan sonra ekran değişti mi? Değiştiyse adım UYGULANMAZ (bayat koordinat = yanlış tıklama).
    //    Adım atılır, döngü yeni kareyle sürer; `seen` temizlenir çünkü dünya gerçekten değişti.
    if (opts.sameScreen) {
      let now: VisionFrame;
      try {
        now = await opts.capture();
      } catch (e) {
        // Ekran değişimi beklenirken kare alınamadı (ör. süre doldu): koşuyu bitirme.
        // Adım UYGULANMAZ; sonraki tur taze kareyle devam eder.
        stale++;
        seen.clear();
        trail.push(`${rounds}: ekran değişimi doğrulanamadı — adım uygulanmadı (${(e as Error).message})`);
        opts.onStep?.({ round: rounds, step, trail: [...trail] });
        if (stale >= MAX_STALE) {
          return { ...base, rounds, ok: false, reason: "screen_changed", message: "Ekran değişimi doğrulanamadı; adım uygulanmadı" };
        }
        continue;
      }
      let same = false;
      try {
        same = await opts.sameScreen(frame, now, step);
      } catch (e) {
        return { ...base, rounds, ok: false, reason: "capture_failed", message: `Kare karşılaştırılamadı: ${(e as Error).message}` };
      }
      if (!same) {
        stale++;
        seen.clear();
        trail.push(`${rounds}: ekran değişti — adım uygulanmadı`);
        opts.onStep?.({ round: rounds, step, trail: [...trail] });
        if (stale >= MAX_STALE) {
          return { ...base, rounds, ok: false, reason: "screen_changed", message: "Ekran onay beklerken sürekli değişti; adım uygulanmadı" };
        }
        continue;
      }
      stale = 0;
    }

    // 8) Uygula.
    try {
      await opts.apply(stepPlans(step, { bounds: opts.bounds, scale: opts.scale }), step);
    } catch (e) {
      if (isUserControl(e)) {
        return { ...base, rounds, ok: false, reason: "user_control", message: (e as Error).message };
      }
      failures++;
      trail.push(`${rounds}: başarısız — ${(e as Error).message}`);
      if (failures >= MAX_FAILED_STEPS) {
        return { ...base, rounds, ok: false, reason: "failed", message: `${MAX_FAILED_STEPS} adım başarısız oldu; durduruldu` };
      }
      continue;
    }
    failures = 0;
    trail.push(`${rounds}: ${step.action}${key.slice(step.action.length)}`);
    appliedSteps.push(key);
    opts.onStep?.({ round: rounds, step, trail: [...trail] });
  }

  return { ...base, rounds, ok: false, reason: "max_rounds", message: "Bu iş uzun sürüyor; durdum" };
}
