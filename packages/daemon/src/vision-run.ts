/**
 * `/vision/run` üretim bağlaması — HTTP'den bağımsız (route ince kalır, burası ayrı test edilir).
 *
 * Zincir:  capture (captureScreenForModel)  →  ask (Google vision sağlayıcısı)
 *          →  approve (security: pendingApproval, her adım kart)  →  sameScreen (ekran değişti mi?)
 *          →  apply (actions: runInput → hypr-input / execInput)  →  yeni kare
 *
 * Anahtar yoksa döngü HİÇ başlamaz (ne kare alınır ne modele gidilir).
 */
import { runInput } from "./actions";
import {
  captureScreenForModel,
  isHyprlandSession,
  sameScreen as sameScreenImpl,
  screenScale,
  type Capture,
  type ModelCapture,
} from "./desktop";
import { gridPoint, hyprActiveWindow, hyprMonitorBounds, hyprTarget, hyprWindowAt, type Bounds } from "./hypr-input";
import type { Security } from "./security";
import { MAX_STALE, stepPlans, visionLoop, type VisionFrame, type VisionResult, type VisionStep } from "./vision-loop";
import { pendingApproval } from "./vision-approval";
import { askVision, visionProvider, type VisionProvider } from "./vision-provider";

/** Loop için hazırlanmış kare + (varsa) gerçek yakalamanın kendisi. */
export type CapturedFrame = VisionFrame & { capture?: Capture };

export type RunVisionDeps = {
  sec: Security;
  /** Sağlayıcı çözümü (testte sahte; üretimde `visionProvider(process.env)`). */
  provider: () => { ok: true; provider: VisionProvider } | { ok: false; error: string };
  /** Ekran karesi. `unchanged` gelirse model çağrılmaz (aynı kareyi tekrar sormak anlamsız). */
  capture: (opts?: { signal?: AbortSignal }) => Promise<CapturedFrame>;
  /**
   * Kare karşılaştırması (üretimde desktop.ts:sameScreen — çözülemezse false).
   * `region` verilirse YALNIZ o bölge karşılaştırılır (hedef noktası olan adımlar);
   * verilmezse bütün ekran (hedef noktası olmayan adımlar, ör. type).
   */
  sameScreen: (prev: CapturedFrame, next: CapturedFrame, region?: RegionRect) => Promise<boolean>;
  /** Model çağrısı (testte sahte). */
  ask?: typeof askVision;
  /** Girdi uygulama (üretimde actions.ts:runInput). */
  apply?: typeof runInput;
  /** Aktif pencere kimliği (`pid:address`). Onay kartı gösterilirken YAKALANIR, uygulama anında doğrulanır. */
  target?: () => Promise<string | null>;
  /**
   * Tıklama noktasını (MANTIKSAL piksel) içeren pencerenin kimliği + geometrisi (`address@x,y WxH`).
   * Kart öncesi yakalanır, onay sonrası doğrulanır. Üretimde `hyprWindowAt`.
   */
  windowAt?: (point: { x: number; y: number }) => Promise<string | null>;
  bounds: () => Promise<Bounds>;
  scale: () => Promise<number>;
  maxRounds?: number;
  maxStale?: number;
};

export type RunVisionOpts = { goal: string; session?: string | null; signal?: AbortSignal };

/** Fiziksel piksel dikdörtgeni (yakalanan karenin koordinat uzayı). */
export type RegionRect = { x: number; y: number; w: number; h: number };

/**
 * Adımın hedef noktasını FİZİKSEL piksel + koruma bölgesi olarak döner.
 * Hedef noktası yoksa (type / done) `null` → bütün ekran koruması kullanılır.
 */
export function stepRegion(
  step: VisionStep,
  opts: { bounds: Bounds; scale: number; size?: number },
): { point: { x: number; y: number }; region: RegionRect } | null {
  const plans = stepPlans(step, { bounds: opts.bounds, scale: opts.scale });
  const plan = plans.find((p) => p.kind === "move") ?? plans.find((p) => p.kind === "click");
  if (!plan || (plan.kind !== "move" && plan.kind !== "click")) return null;
  const x = "x" in plan ? plan.x : null;
  const y = "y" in plan ? plan.y : null;
  if (x === null || y === null) return null;
  const size = opts.size ?? 320;
  const half = Math.round(size / 2);
  return { point: { x, y }, region: { x: x - half, y: y - half, w: size, h: size } };
}

/**
 * FİZİKSEL piksel bölgesini kare (model görüntüsü) piksel uzayına çevirir.
 *
 * `stepRegion` plan koordinatıyla (fiziksel px) çalışır, ama `sameScreenRegion` karşılaştırmayı
 * yakalanan kare üzerinde yapar — kare küçültülmüş olabilir (ör. 4096 → 1280). Oranı
 * "kare genişliği / fiziksel ekran genişliği" olarak çıkarırız; bölge kare dışına taşarsa kırpılır.
 * Kare boyutu yoksa/bölge kareyle kesişmiyorsa `null` — uydurma bölge üretilmez.
 */
export function frameRegion(
  region: RegionRect,
  opts: { bounds: Bounds; scale: number; frame: { width: number; height: number } },
): RegionRect | null {
  const s = opts.scale > 0 ? opts.scale : 1;
  const physW = opts.bounds.width * s;
  const physH = opts.bounds.height * s;
  const fw = Math.round(opts.frame.width);
  const fh = Math.round(opts.frame.height);
  if (!(physW > 0 && physH > 0 && fw > 0 && fh > 0)) return null;
  const rx = fw / physW;
  const ry = fh / physH;
  const x0 = Math.max(0, Math.round((region.x - opts.bounds.x) * rx));
  const y0 = Math.max(0, Math.round((region.y - opts.bounds.y) * ry));
  const x1 = Math.min(fw, Math.round((region.x - opts.bounds.x + region.w) * rx));
  const y1 = Math.min(fh, Math.round((region.y - opts.bounds.y + region.h) * ry));
  if (!(x1 > x0 && y1 > y0)) return null; // bölge kareyle kesişmiyor
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export type VisionRunResult =
  | { ok: true; result: VisionResult; applied: number; cards: number }
  | { ok: false; error: string; status: number; result?: undefined };

/** Tek döngü kilidi: daemon'da aynı anda ikinci bir vision koşusu olmaz. */
let running = false;
export function visionRunning(): boolean {
  return running;
}
/** Yalnız testler için: kilit takılı kalırsa temizle. */
export function resetVisionLock() {
  running = false;
}

/** `unchanged` daraltması: TS `in` ile daraltmadığı için açık koruyucu. */
function isUnchanged(c: ModelCapture): c is Extract<ModelCapture, { unchanged: true }> {
  return c.ok === true && "unchanged" in c && c.unchanged === true;
}

function frameOf(c: CapturedFrame): VisionFrame {
  return { base64: c.base64, mime: c.mime, width: c.width, height: c.height };
}

export async function runVision(deps: RunVisionDeps, opts: RunVisionOpts): Promise<VisionRunResult> {
  const goal = String(opts.goal ?? "").trim();
  if (!goal) return { ok: false, status: 400, error: "Hedef (goal) gerekli" };
  if (goal.length > 500) return { ok: false, status: 400, error: "Hedef çok uzun (en fazla 500 karakter)" };

  // Anahtar yoksa döngü BAŞLAMAZ: tek kare bile alınmaz, modele gidilmez.
  const p = deps.provider();
  if (!p.ok) return { ok: false, status: 400, error: p.error };

  if (running) return { ok: false, status: 409, error: "Bir vision koşusu zaten çalışıyor; bitmesini bekle" };
  running = true;

  let applied = 0;
  let cards = 0;
  // Yazma hedefi ONAY anında yakalanır: kullanıcı kartı görürken odak değişirse yazma uygulanmaz.
  let typeTarget: string | null = null;
  const ask = deps.ask ?? askVision;
  const apply = deps.apply ?? runInput;

  try {
    // Geometri bir kez okunur: döngü boyunca koordinat sözleşmesi sabit kalmalı.
    const [bounds, scale] = [await deps.bounds(), await deps.scale()];

    // Kart açılmadan HEMEN önce yakalanan hedef bilgisi:
    // - type/scroll: aktif pencere kimliği (`pid:address`)
    // - click: tıklama noktasını içeren pencerenin kimliği + geometrisi (`address@x,y WxH`)
    let preCardWindow: string | null = null;
    const approve = async (step: VisionStep) => {
      cards++;
      typeTarget = null;
      preCardWindow = null;
      if (step.action === "type" || step.action === "scroll") {
        // Aktif pencere okunamazsa kart açılmaz, adım uygulanmaz (güvenli taraf).
        try {
          preCardWindow = deps.target ? await deps.target() : null;
        } catch {
          preCardWindow = null;
        }
        if (!preCardWindow) return false;
        if (step.action === "type") typeTarget = preCardWindow;
      }
      if (step.action === "click") {
        // Hedef pencere bulunamazsa kart açılmaz, adım uygulanmaz (güvenli taraf).
        try {
          const pt = gridPoint(bounds, { x: step.x, y: step.y });
          preCardWindow = deps.windowAt ? await deps.windowAt(pt) : null;
        } catch {
          preCardWindow = null;
        }
        if (!preCardWindow) return false;
      }
      return pendingApproval(deps.sec, { bounds, scale, session: opts.session ?? null, signal: opts.signal })(step);
    };

    const result = await visionLoop({
      enabled: true,
      goal,
      bounds,
      scale,
      maxRounds: deps.maxRounds,
      signal: opts.signal,
      capture: async () => frameOf(await deps.capture({ signal: opts.signal })),
      ask: async (req) => ask(p.provider, req, { signal: opts.signal }),
      approve,
      // Onaydan sonra ANLIK koruma: hedef bayatlamışsa adım uygulanmaz.
      // - type/scroll: aktif pencere kimliği (hyprctl activewindow adresi) kart öncesiyle aynı mı?
      // - click: tıklama noktasını içeren pencerenin kimliği + geometrisi (hyprctl clients) aynı mı?
      sameScreen: async (_prev, _next, step) => {
        const win = preCardWindow;
        preCardWindow = null;
        if (step && (step.action === "type" || step.action === "scroll")) {
          if (!win) return false; // kart öncesi pencere kimliği yok → uygulanmaz
          let nowWin: string | null = null;
          try {
            nowWin = deps.target ? await deps.target() : null;
          } catch {
            nowWin = null;
          }
          return nowWin !== null && nowWin === win; // pencere değişti/okunamadı → uygulanmaz
        }
        if (step && step.action === "click") {
          if (!win) return false; // kart öncesi pencere bilgisi yok → uygulanmaz
          let nowWin: string | null = null;
          try {
            const pt = gridPoint(bounds, { x: step.x, y: step.y });
            nowWin = deps.windowAt ? await deps.windowAt(pt) : null;
          } catch {
            nowWin = null;
          }
          return nowWin !== null && nowWin === win; // pencere/geometri değişti ya da bulunamadı → uygulanmaz
        }
        return false; // güvenli taraf: hedef doğrulanamadı
      },
      apply: async (plans) => {
        // `expectTarget` YALNIZ yazma planında verilir; click/scroll hedef pencereye bağlı değildir.
        const wantsType = plans.some((p) => p.kind === "type");
        await apply(plans, {
          signal: opts.signal,
          scale,
          geometry: undefined,
          expectTarget: wantsType && typeTarget ? typeTarget : undefined,
        });
        applied++;
      },
    });
    return { ok: true, result, applied, cards };
  } catch (e) {
    return { ok: false, status: 500, error: `Vision koşusu çöktü: ${(e as Error).message}` };
  } finally {
    running = false;
  }
}

/** Üretim yakalaması: `captureScreenForModel` sonucunu döngü karesine çevirir. */
export async function captureForVision(
  capture: (opts?: { maxEdge?: number; fresh?: boolean }) => Promise<ModelCapture>,
  opts: { maxEdge?: number; signal?: AbortSignal; fresh?: boolean } = {},
): Promise<CapturedFrame> {
  let c = await capture({ maxEdge: opts.maxEdge, fresh: opts.fresh });
  if (c.ok === false) throw new Error(c.error);
  if (isUnchanged(c)) {
    // Ekran değişmedi: koşuyu capture_failed ile bitirme, taze kare iste.
    c = await capture({ maxEdge: opts.maxEdge, fresh: true });
    if (c.ok === false) throw new Error(c.error);
    if (isUnchanged(c)) throw new Error("Ekran değişmedi");
  }
  if (opts.signal?.aborted) throw new Error("Durduruldu");
  // Prompt MANTIKSAL piksel söyler; yakalama fiziksel boyut verir → ölçeğe bölünür.
  const s = c.scale > 0 ? c.scale : 1;
  return {
    base64: c.base64,
    mime: c.mime,
    width: Math.max(1, Math.round(c.width / s)),
    height: Math.max(1, Math.round(c.height / s)),
    capture: c,
  };
}

/** Üretim varsayılanları: geometri Hyprland'den, yoksa KDE geometrisi (actions.ts zaten okur). */
const FALLBACK_BOUNDS: Bounds = { x: 0, y: 0, width: 1920, height: 1080 };

/**
 * `/vision/run` için ÜRETİM bağımlılıkları. server.ts yalnız bunu çağırır.
 *
 * - capture: `captureScreenForModel` (Sky Dive küçültme/kırpma mantığı aynen)
 * - sameScreen: `desktop.ts:sameScreen` (çözülemezse false → adım uygulanmaz)
 * - bounds/scale: `hyprMonitorBounds` + `screenScale`
 * - provider: `visionProvider(process.env)` (anahtar yoksa döngü başlamaz)
 * - target: `resolveTarget` — varsayılan Hyprland'de `hyprTarget(hyprActiveWindow())`, KDE'de `undefined`
 *   (KDE/ydotool yolu `expectTarget` almaz; mevcut davranış bit-for-bit korunur)
 * - apply: `runInput` (Hyprland → hypr-input, KDE → execInput)
 */
export function productionVisionDeps(
  opts: {
    sec: Security;
    resolveTarget?: () => Promise<string | null>;
    /** Tıklama noktasındaki pencereyi veren çözümü (testlerde enjekte edilir). */
    resolveWindowAt?: (point: { x: number; y: number }) => Promise<string | null>;
    capture?: typeof captureScreenForModel;
    sameScreen?: typeof sameScreenImpl;
    apply?: typeof runInput;
    /** Oturum tespiti (testlerde enjekte edilir; üretimde `isHyprlandSession`). */
    hyprland?: () => boolean;
  },
): RunVisionDeps {
  const capture = opts.capture ?? captureScreenForModel;
  const same = opts.sameScreen ?? sameScreenImpl;
  const isHypr = opts.hyprland ?? (() => isHyprlandSession());
  const target =
    opts.resolveTarget ??
    (isHypr()
      ? async () => hyprTarget(await hyprActiveWindow())
      : undefined);
  const windowAt =
    opts.resolveWindowAt ?? (isHypr() ? async (pt: { x: number; y: number }) => hyprWindowAt(pt) : undefined);
  return {
    sec: opts.sec,
    provider: () => visionProvider(process.env),
    capture: (o) => captureForVision((x) => capture(x), { maxEdge: 1568, signal: o?.signal, fresh: true }),
    sameScreen: (prev, next) => same(prev, next),
    target,
    windowAt,
    bounds: async () => (await hyprMonitorBounds())?.bounds ?? FALLBACK_BOUNDS,
    scale: async () => (await hyprMonitorBounds())?.scale ?? screenScale(),
    apply: opts.apply ?? runInput,
  };
}

export { MAX_STALE };
