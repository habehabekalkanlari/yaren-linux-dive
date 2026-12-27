import { parseHyprlandMonitors, pickHyprlandMonitor, run, which, type InputPlan } from "./desktop";

/**
 * Hyprland girdi sürücüsü.
 *
 * KDE yolu (ydotool, göreli hareket + KWin imleç geri beslemesi) `desktop.ts:execInput` içinde AYNEN kalır;
 * bu modül yalnızca `HYPRLAND_INSTANCE_SIGNATURE` varken `actions.ts` tarafından seçilir.
 *
 * Araç seçimi OpenSky'nin Hyprland yolundan gelir ve değiştirilmez:
 *   imleç taşıma → `hyprctl dispatch hl.dsp.cursor.move({ x = .., y = .. })`
 *   tıklama     → `wlrctl pointer click <button>`
 *   yazma       → `wtype -` (metin stdin'den)
 *   doğrulama   → `hyprctl -j activewindow` (pid:address, xwayland)
 * ydotool burada ASLA çağrılmaz: Hyprland'da uinput doğrulama zinciri yok, birincil yol wtype/wlrctl/hyprctl.
 */

/** Model koordinat uzayı: 0..1000 (OpenSky `local-vision.js` şeması). */
export const GRID_MAX = 1000;

export type Bounds = { x: number; y: number; width: number; height: number };
export type MonitorBox = Bounds & { scale: number };

function clampGrid(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(GRID_MAX, Math.max(0, v));
}

/**
 * Modelin 0..1000 normalize koordinatını monitörün MANTIKSAL pikseline çevirir (`pointer.js:gridPoint`):
 * 0 → ilk piksel, 1000 → son piksel (genişlik−1, taşma yok), aralık dışı kırpılır.
 */
export function gridPoint(bounds: Bounds, point: { x: number; y: number }): { x: number; y: number } {
  const offset = (value: number, extent: number) =>
    Math.min(Math.max(0, extent - 1), Math.round((clampGrid(value) * extent) / GRID_MAX));
  return { x: bounds.x + offset(point.x, bounds.width), y: bounds.y + offset(point.y, bounds.height) };
}

/**
 * `hyprctl -j monitors` fiziksel boyut verir; Hyprland girdisi MANTIKSAL pikselle çalışır.
 * Bu yüzden genişlik/yükseklik ölçeğe bölünür (3840x2160 @2 → 1920x1080), ofset aynen kalır.
 */
export function hyprlandBounds(monitor: MonitorBox): Bounds {
  const s = monitor.scale > 0 ? monitor.scale : 1;
  return {
    x: monitor.x,
    y: monitor.y,
    width: Math.max(1, Math.round(monitor.width / s)),
    height: Math.max(1, Math.round(monitor.height / s)),
  };
}

/* ------------------------------ aktif pencere (hedef doğrulama) ------------------------------ */

export type HyprWindow =
  | { ok: true; pid: number; address: string; xwayland: boolean | undefined; title: string; app: string }
  | { ok: false; error: string };

const ADDRESS = /^0x[1-9a-f][0-9a-f]{0,15}$/i;

/**
 * `hyprctl -j activewindow` çıktısı. pid + address doğrulanamazsa ok:false — uydurma hedef yok.
 * Boş nesne `{}` (odakta pencere yok) da ok:false döner.
 */
export function parseHyprActiveWindow(stdout: string): HyprWindow {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { ok: false, error: "activewindow okunamadı" };
  }
  if (!raw || typeof raw !== "object") return { ok: false, error: "aktif pencere yok" };
  const pid = Number(raw.pid);
  const address = typeof raw.address === "string" ? raw.address : "";
  if (!Number.isSafeInteger(pid) || pid <= 0) return { ok: false, error: "aktif pencere yok (pid)" };
  if (!ADDRESS.test(address)) return { ok: false, error: "aktif pencere yok (address)" };
  return {
    ok: true,
    pid,
    address,
    xwayland: typeof raw.xwayland === "boolean" ? raw.xwayland : undefined,
    title: String(raw.title ?? ""),
    app: String(raw.class ?? raw.initialClass ?? ""),
  };
}

/** Hedef kimliği `pid:address`. Yaren'in kendi süreci hedef sayılmaz (kendine yazma yok). */
export function hyprTarget(window: HyprWindow, selfPid: number = process.pid): string | null {
  if (!window.ok) return null;
  if (window.pid === selfPid) return null;
  return `${window.pid}:${window.address}`;
}

export async function hyprActiveWindow(): Promise<HyprWindow> {
  const r = await run(["hyprctl", "-j", "activewindow"], { timeoutMs: 3000 });
  if (r.code !== 0) return { ok: false, error: "hyprctl activewindow başarısız" };
  return parseHyprActiveWindow(r.stdout);
}

/* ------------------------------ istemciler (tıklama hedefi) ------------------------------ */

export type HyprClientWindow = {
  address: string;
  at: { x: number; y: number };
  size: { width: number; height: number };
};

/** `hyprctl -j clients` çıktısı. Okunamazsa null — uydurma geometri yok. */
export function parseHyprClients(stdout: string): HyprClientWindow[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const out: HyprClientWindow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const address = typeof o.address === "string" ? o.address : "";
    if (!ADDRESS.test(address)) continue;
    const at = o.at;
    const size = o.size;
    if (!Array.isArray(at) || at.length < 2 || !Array.isArray(size) || size.length < 2) continue;
    const x = Number(at[0]);
    const y = Number(at[1]);
    const w = Number(size[0]);
    const h = Number(size[1]);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    out.push({ address, at: { x, y }, size: { width: w, height: h } });
  }
  return out;
}

/** Noktayı içeren pencere. Üst üste binmişse listedeki son (üstteki) pencere seçilir. */
export function windowAtPoint(clients: HyprClientWindow[], point: { x: number; y: number }): HyprClientWindow | null {
  let found: HyprClientWindow | null = null;
  for (const w of clients) {
    if (point.x >= w.at.x && point.x < w.at.x + w.size.width && point.y >= w.at.y && point.y < w.at.y + w.size.height) {
      found = w;
    }
  }
  return found;
}

/** Pencere kimliği + geometrisi: `address@x,y WxH`. */
export function windowIdentity(w: HyprClientWindow): string {
  return `${w.address}@${w.at.x},${w.at.y} ${w.size.width}x${w.size.height}`;
}

/** Tıklama noktasını içeren pencerenin kimliği + geometrisi. Bulunamazsa null. */
export async function hyprWindowAt(point: { x: number; y: number }): Promise<string | null> {
  const r = await run(["hyprctl", "-j", "clients"], { timeoutMs: 3000 });
  if (r.code !== 0) return null;
  const clients = parseHyprClients(r.stdout);
  if (!clients) return null;
  const w = windowAtPoint(clients, point);
  return w ? windowIdentity(w) : null;
}

/* ------------------------------ imleç ------------------------------ */

export type CursorRead = { ok: true; x: number; y: number } | { ok: false };

/** İmleç konumu `hyprctl -j cursorpos`. Okunamazsa ok:false (tahmin yok). */
export async function hyprCursor(): Promise<CursorRead> {
  try {
    const r = await run(["hyprctl", "-j", "cursorpos"], { timeoutMs: 3000 });
    if (r.code !== 0) return { ok: false };
    const j = JSON.parse(r.stdout) as { x?: unknown; y?: unknown };
    const x = Number(j.x);
    const y = Number(j.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false };
    return { ok: true, x: Math.round(x), y: Math.round(y) };
  } catch {
    return { ok: false };
  }
}

/** İmleci MANTIKSAL piksele taşır. Hyprland "ok" dışında bir şey dönerse hata (sessiz başarısızlık yok). */
export async function hyprMoveTo(point: { x: number; y: number }): Promise<void> {
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) throw new Error("Geçersiz imleç koordinatı");
  const r = await run(["hyprctl", "dispatch", `hl.dsp.cursor.move({ x = ${x}, y = ${y} })`], { timeoutMs: 5000 });
  if (r.code !== 0 || r.stdout.trim() !== "ok") {
    throw new Error(`hyprctl imleci taşıyamadı (${r.code}): ${(r.stderr || r.stdout).slice(0, 200)}`);
  }
}

/* ------------------------------ Pointer.borrow ------------------------------ */

export const TAKE_CONTROL = "Paused · You took control";
const FREE_TRIES = 100;
const FREE_WAIT_MS = 50;
const REST_MS = 15;
const SETTLE_MS = 30;
/** Bu mesafeden büyük "el kaydırması" güncel olmayan okumadır (OpenSky: 200 px). */
export const HAND_LIMIT = 200;

export type BorrowIO = {
  cursor: () => Promise<CursorRead>;
  move: (point: { x: number; y: number }) => Promise<void>;
  pressing?: () => boolean;
  delay?: (ms: number) => Promise<void>;
};

/**
 * İmleci ödünç al (`pointer.js:Pointer.borrow`, TS'e çeviri):
 *  1) kullanıcı sürüklüyorsa bekle, olmazsa "Paused · You took control"
 *  2) ev konumunu kaydet, hedefe taşı, kısa dinlenme
 *  3) imleç hedefte değilse BİR KEZ yeniden taşı
 *  4) aksiyon en fazla bir kez çalışır
 *  5) her durumda (finally) imleci kullanıcının bıraktığı yere koy: ev + el kaydırması;
 *     kaydırma 200 px'ten büyükse ya da imleç tam evde duruyorsa kaydırma 0 sayılır.
 */
export async function borrowPointer(
  io: BorrowIO,
  target: { x: number; y: number },
  act: (place: { x: number; y: number }) => Promise<void>,
  rest = REST_MS,
): Promise<void> {
  const delay = io.delay ?? ((ms: number) => Bun.sleep(ms));
  const free = async () => {
    for (let i = 0; i < FREE_TRIES; i++) {
      if (!io.pressing?.()) return;
      await delay(FREE_WAIT_MS);
    }
    throw new Error(TAKE_CONTROL);
  };
  const ready = async () => {
    await free();
    if (io.pressing?.()) throw new Error(TAKE_CONTROL);
  };

  await free();
  const home = await io.cursor();
  await io.move(target);
  try {
    await delay(rest);
    await ready();
    const now = await io.cursor();
    if (!(now.ok && now.x === target.x && now.y === target.y)) {
      await io.move(target);
      await ready();
    }
    await act(target);
    await delay(SETTLE_MS);
  } finally {
    if (home.ok) {
      const now = await io.cursor();
      let hx = 0;
      let hy = 0;
      if (now.ok) {
        hx = now.x - target.x;
        hy = now.y - target.y;
        if (Math.hypot(hx, hy) > HAND_LIMIT || (now.x === home.x && now.y === home.y)) {
          hx = 0;
          hy = 0;
        }
      }
      try {
        await io.move({ x: Math.round(home.x + hx), y: Math.round(home.y + hy) });
      } catch { /* pencere taşınmış/ekran değişmiş olabilir: aksiyon yine de başarılı sayılır */ }
    }
  }
}

/* ------------------------------ kaydırma ------------------------------ */

/** Piksel → wlrctl adımı: 100 px ≈ 1 adım, en az 1 adım (`wayland.js:scrollSteps`). */
export function scrollSteps(dy: number): number {
  if (!Number.isFinite(dy) || dy === 0) return 0;
  return Math.sign(dy) * Math.max(1, Math.round(Math.abs(dy) / 100));
}

/* ------------------------------ sürücü ------------------------------ */

/** Hyprland monitörünün mantıksal sınırları; okunamazsa null (uydurma yok). */
export async function hyprMonitorBounds(): Promise<{ bounds: Bounds; scale: number } | null> {
  const r = await run(["hyprctl", "-j", "monitors"], { timeoutMs: 3000 });
  if (r.code !== 0) return null;
  const mon = pickHyprlandMonitor(parseHyprlandMonitors(r.stdout));
  if (!mon) return null;
  return { bounds: hyprlandBounds(mon), scale: mon.scale > 0 ? mon.scale : 1 };
}

export type HyprInputOpts = {
  signal?: AbortSignal;
  scale?: number;
  /** Beklenen `pid:address`; verilirse yazma öncesi doğrulanır. */
  expectTarget?: string;
};

/**
 * Plan listesini Hyprland araçlarıyla uygular. Plan koordinatları FİZİKSEL pikseldir (actions.ts
 * mantıksal → fiziksel çevirisini yapar); Hyprland mantıksal beklediği için ölçeğe bölünür.
 */
export async function hyprExecInput(plans: InputPlan[], opts: HyprInputOpts = {}): Promise<void> {
  if (!which("hyprctl")) throw new Error("hyprctl bulunamadı; Hyprland girdisi için hyprctl gerekli");
  const needs = new Set(plans.map((p) => p.kind));
  if ((needs.has("click") || needs.has("scroll")) && !which("wlrctl")) throw new Error("wlrctl kurulu değil; tıklama için wlrctl gerekli");
  if (needs.has("type") && !which("wtype")) throw new Error("wtype kurulu değil; yazma için wtype gerekli");
  if (plans.length === 0) return;

  const scale = opts.scale && opts.scale > 0 ? opts.scale : ((await hyprMonitorBounds())?.scale ?? 1);
  const toLogical = (p: { x: number; y: number }) => ({
    x: Math.round(p.x / scale),
    y: Math.round(p.y / scale),
  });

  const io: BorrowIO = { cursor: hyprCursor, move: hyprMoveTo };
  const click = async (button: "left" | "right" | "middle") => {
    const r = await run(["wlrctl", "pointer", "click", button], { timeoutMs: 15_000 });
    if (r.code !== 0) throw new Error(`wlrctl tıklayamadı (${r.code}): ${r.stderr.slice(0, 200)}`);
  };

  for (let i = 0; i < plans.length; i++) {
    if (opts.signal?.aborted) return;
    const p = plans[i];
    if (p.kind === "move") {
      // Arkasından tıklama geliyorsa hareket borrow içinde yapılır: imleç önce eve kaydedilir.
      if (plans[i + 1]?.kind === "click") continue;
      await hyprMoveTo(toLogical(p));
      continue;
    }
    if (p.kind === "click") {
      const prev = plans[i - 1];
      let place: { x: number; y: number };
      if (prev && prev.kind === "move") place = toLogical(prev);
      else {
        const now = await hyprCursor();
        if (!now.ok) throw new Error("İmleç konumu okunamadı; tıklama için gereklidir");
        place = { x: now.x, y: now.y };
      }
      await borrowPointer(io, place, () => click(p.button), REST_MS);
      continue;
    }
    if (p.kind === "scroll") {
      // Kaydırma imlecin ALTINDAKİ yüzeye gider: arkada hareket planı varsa önce o uygulanır (yukarıda).
      const steps = scrollSteps(p.dy);
      if (steps === 0) throw new Error("Kaydırma mesafesi 0; kaydırma uygulanmadı");
      const r = await run(["wlrctl", "pointer", "scroll", String(steps), "0"], { timeoutMs: 15_000 });
      if (r.code !== 0) throw new Error(`wlrctl kaydıramadı (${r.code}): ${r.stderr.slice(0, 200)}`);
      continue;
    }
    // type: hedef pencere doğrulanmadan tek karakter gitmez.
    const w = await hyprActiveWindow();
    if (!w.ok) throw new Error("Hedef pencere okunamadı; yazma için aktif pencere gerekli");
    const current = hyprTarget(w);
    if (!current) throw new Error("Odaktaki pencere Yaren'in kendisi; yazma reddedildi");
    if (opts.expectTarget && opts.expectTarget !== current) {
      throw new Error(`Hedef pencere değişti (${current}); yeniden isteyin`);
    }
    if (typeof w.xwayland !== "boolean") throw new Error("Pencere türü okunamadı; yazma reddedildi");
    if (w.xwayland) throw new Error("Uygulamayı Wayland kipinde açın; XWayland penceresine yazılmaz");
    if (opts.signal?.aborted) return;
    const r = await run(["wtype", "-"], { timeoutMs: 30_000, stdin: p.text });
    if (r.code !== 0) throw new Error(`wtype yazamadı (${r.code}): ${r.stderr.slice(0, 200)}`);
  }
}
