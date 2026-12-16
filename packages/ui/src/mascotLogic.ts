/**
 * Maskot saf mantığı (Electron/DOM yok — bun test ile test edilir).
 * Renkler yaren-obsidian: zemin #202020, yüzey #2c2c2c, kenarlık #383838, vurgu #ff7b00.
 * Durum LED'leri: Listening yeşil, Working turuncu, Completed yeşil sabit, Error kırmızı, Sleep sönük.
 */

export type MascotState = "idle" | "listening" | "working" | "completed" | "error" | "sleep";
export const MASCOT_STATES: MascotState[] = ["idle", "listening", "working", "completed", "error", "sleep"];

export type LedMode = "scan" | "blink" | "spin" | "solid" | "off";

export const MASCOT_STATE: Record<MascotState, { label: string; led: string; mode: LedMode }> = {
  idle: { label: "", led: "#ff7b00", mode: "scan" }, // Knight Rider taraması, vurgu turuncu
  listening: { label: "dinliyorum", led: "#39ff88", mode: "blink" },
  working: { label: "bakıyorum abi", led: "#ff7b00", mode: "spin" },
  completed: { label: "bitti abi", led: "#39ff88", mode: "solid" },
  error: { label: "olmadı abi, bak", led: "#ff5d5d", mode: "solid" },
  sleep: { label: "", led: "#000000", mode: "off" }, // LED sönük, gözler kapalı
};

/** Altyazı 3 saniye kalır. */
export const SUBTITLE_MS = 3000;
/** Çizim katmanı 1 saniye sonra silinir. */
export const DRAW_MS = 1000;
/** Esc Esc penceresi (ms). */
export const DOUBLE_ESC_MS = 1000;
/** Fare hareket ederken maskot durur (animasyonlar duraklar). */
export const POINTER_PAUSE_MS = 500;
/** Completed/Error yazısı bu kadar kalır, sonra idle'a döner. */
export const STATE_HOLD_MS = 3500;
/** Altyazıda gösterilecek azami karakter (fazlası loga). */
export const SUBTITLE_MAX = 120;
export const GREETING = "Merhaba abi";
export const DEFAULT_MASCOT_SIZE = 96;

export function isMascotState(v: unknown): v is MascotState {
  return typeof v === "string" && (MASCOT_STATES as string[]).includes(v);
}

/** Uzun cevabı kısalt: tek satır, boşluklar sadeleşir, sığmazsa … (detay loga yazılır). */
export function shortenSubtitle(text: string, max = SUBTITLE_MAX): string {
  const one = String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, Math.max(1, max - 1));
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.55 ? cut.slice(0, sp) : cut).trimEnd() + "…";
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type Pose = { tilt: number; eyeX: number; eyeY: number };

/** Fareye göre kafa duruşu: tilt ±18°, göz kayması ±1. Fare yoksa nötr. */
export function headPose(cursor: { x: number; y: number } | null | undefined, center: { x: number; y: number }): Pose {
  if (!cursor) return { tilt: 0, eyeX: 0, eyeY: 0 };
  const dx = cursor.x - center.x;
  const dy = cursor.y - center.y;
  return {
    tilt: Math.round(clamp((dx / 300) * 18, -18, 18)),
    eyeX: Number(clamp(dx / 300, -1, 1).toFixed(3)),
    eyeY: Number(clamp(dy / 300, -1, 1).toFixed(3)),
  };
}

/** Kullanıcı fareyi hareket ettirdiyse (son hareket < POINTER_PAUSE_MS) maskot durur. */
export function pausedByPointer(lastMoveAt: number | null | undefined, now: number): boolean {
  return typeof lastMoveAt === "number" && now - lastMoveAt >= 0 && now - lastMoveAt < POINTER_PAUSE_MS;
}

/** İki Esc 1 saniye içinde mi? */
export function isDoubleEsc(prevAt: number | null | undefined, now: number, windowMs = DOUBLE_ESC_MS): boolean {
  return typeof prevAt === "number" && now >= prevAt && now - prevAt <= windowMs;
}

/** Kulak (FAZ 2) olayı → maskot durumu. Uydurma yok: bilinmeyen olay null. */
export function earEventToMascot(ev: string, text?: string): MascotState | null {
  if (ev === "ready") return "listening";
  if (ev === "update") return text && text.trim() ? "working" : null;
  if (ev === "final") return "completed";
  if (ev === "error") return "error";
  return null;
}

/** Fare maskot penceresinin içinde mi? (tıklamayı engelleme / sürükleme için) */
export function insideRect(p: { x: number; y: number }, r: { x: number; y: number; width: number; height: number }): boolean {
  return p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height;
}

/** Sürükleme sonucu konumu çalışma alanı içinde tut. */
export function clampToWorkArea(
  pos: { x: number; y: number },
  size: { width: number; height: number },
  area: { x: number; y: number; width: number; height: number },
): { x: number; y: number } {
  return {
    x: Math.round(clamp(pos.x, area.x, Math.max(area.x, area.x + area.width - size.width))),
    y: Math.round(clamp(pos.y, area.y, Math.max(area.y, area.y + area.height - size.height))),
  };
}

/* ------------------------------ çizim katmanı (3.6) ------------------------------ */

export type DrawSpec =
  | { kind: "ring"; x: number; y: number; r: number }
  | { kind: "box"; x: number; y: number; w: number; h: number }
  | { kind: "arrow"; from: { x: number; y: number }; to: { x: number; y: number } };

export const DRAW_COLOR = "#ff7b00";
export const RING_R = 26;
export const BOX_W = 168;
export const BOX_H = 52;

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 20000;

/** Ham istek → güvenli çizim tanımı (koordinatlar MANTIKSAL ekran pikseli). Geçersizse null. */
export function normalizeDraw(raw: any): DrawSpec | null {
  if (!raw || typeof raw !== "object") return null;
  if (raw.kind === "ring") {
    if (!num(raw.x) || !num(raw.y)) return null;
    const r = num(raw.r) && raw.r > 4 && raw.r < 400 ? Math.round(raw.r) : RING_R;
    return { kind: "ring", x: Math.round(raw.x), y: Math.round(raw.y), r };
  }
  if (raw.kind === "box") {
    if (!num(raw.x) || !num(raw.y)) return null;
    const w = num(raw.w) && raw.w > 8 && raw.w < 2000 ? Math.round(raw.w) : BOX_W;
    const h = num(raw.h) && raw.h > 8 && raw.h < 2000 ? Math.round(raw.h) : BOX_H;
    return { kind: "box", x: Math.round(raw.x), y: Math.round(raw.y), w, h };
  }
  if (raw.kind === "arrow") {
    if (!raw.from || !raw.to || !num(raw.from.x) || !num(raw.from.y) || !num(raw.to.x) || !num(raw.to.y)) return null;
    return { kind: "arrow", from: { x: Math.round(raw.from.x), y: Math.round(raw.from.y) }, to: { x: Math.round(raw.to.x), y: Math.round(raw.to.y) } };
  }
  return null;
}

/** "Şuraya tıkla" → halka; hedefli tıklama ("Bu buton") → kutu; fare hareketi → ok. */
export function drawForAction(a: { action: "click" | "mouse_move"; x: number; y: number; target?: string; from?: { x: number; y: number } }): DrawSpec {
  if (a.action === "mouse_move") {
    const from = a.from ?? { x: a.x, y: a.y };
    return { kind: "arrow", from: { x: Math.round(from.x), y: Math.round(from.y) }, to: { x: Math.round(a.x), y: Math.round(a.y) } };
  }
  if (a.target && a.target.trim()) {
    const w = Math.round(clamp(28 + a.target.trim().length * 9, 120, 420));
    return { kind: "box", x: Math.round(a.x), y: Math.round(a.y), w, h: BOX_H };
  }
  return { kind: "ring", x: Math.round(a.x), y: Math.round(a.y), r: RING_R };
}

/** Ok başı üçgeni (uç = to, yön from→to). */
export function arrowHead(from: { x: number; y: number }, to: { x: number; y: number }, size = 16): [number, number][] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const bx = to.x - ux * size;
  const by = to.y - uy * size;
  const half = size * 0.5;
  return [
    [Math.round(to.x), Math.round(to.y)],
    [Math.round(bx + px * half), Math.round(by + py * half)],
    [Math.round(bx - px * half), Math.round(by - py * half)],
  ];
}

/** Log satırı için kısa tanım. */
export function drawLabel(spec: DrawSpec): string {
  if (spec.kind === "ring") return `halka (${spec.x}, ${spec.y}) r=${spec.r}`;
  if (spec.kind === "box") return `kutu (${spec.x}, ${spec.y}) ${spec.w}×${spec.h}`;
  return `ok (${spec.from.x}, ${spec.from.y}) → (${spec.to.x}, ${spec.to.y})`;
}
