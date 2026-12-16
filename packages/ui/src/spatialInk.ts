/**
 * SpatialInk — Cloudglide SpatialInk.swift + CURSOR_REA.md + ARCHITECTURE.md birebir saf mantık.
 * Çizim türleri, renk doğrulama (#F7D96E varsayılan), süre formülleri, cevap/aktivite kartı
 * okuma süresi ve yerleşim cezaları (ada 1e9, diğer kutular 1000+alan, 4 ana yön + çevre + 12x12 ızgara).
 */

export const INK_KINDS = ["highlightBox", "targetRing", "arrow", "callout", "underline", "freehand", "platter"] as const;
export type InkKind = (typeof INK_KINDS)[number];
export const INK_KINDS_LOWER = ["box", "fill", "rect", "line", "circle", "arc", "polyline", "label", "platter"] as const;

/** Geçersiz renkte varsayılan: #F7D96E (247/255, 217/255, 110/255). */
export const INK_DEFAULT_COLOR = "#F7D96E";
export type InkColor = { hex: string; r: number; g: number; b: number; a: number };

export function parseInkColor(input?: string | null): InkColor {
  const s = String(input ?? "").trim();
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
  if (m) {
    const hex = `#${m[1].toUpperCase()}`;
    const a = m[2] ? parseInt(m[2], 16) / 255 : 1;
    return {
      hex,
      r: parseInt(m[1].slice(0, 2), 16),
      g: parseInt(m[1].slice(2, 4), 16),
      b: parseInt(m[1].slice(4, 6), 16),
      a: Number(a.toFixed(3)),
    };
  }
  return parseInkColor(INK_DEFAULT_COLOR)!; // #F7D96E → 247,217,110,1
}

/** Çizim süreleri (saniye) — dosyadaki formüller birebir. */
export function ringBoxDurationSec(width: number, height: number): number {
  return Math.min(0.78, 0.34 + (Math.max(0, width) + Math.max(0, height)) / 950);
}
export function underlineDurationSec(length: number): number {
  return Math.min(0.55, 0.18 + Math.max(0, length) / 1050);
}
export function freehandDurationSec(length: number): number {
  return Math.min(0.95, 0.14 + Math.max(0, length) / 950);
}
export function arrowBodyDurationSec(length: number): number {
  return Math.min(0.6, 0.2 + Math.max(0, length) / 1100);
}
export const ARROW_HEAD_DURATION_SEC = 0.15;
export const ARROW_WING = { min: 8, max: 18, factor: 0.27 };
export const ARROW_START_OFFSET = { far: 48, near: 28 };

/** Ok ucu kanat genişliği: min(18, max(8, uzunluk*0.27)). */
export function arrowWing(length: number): number {
  return Math.min(ARROW_WING.max, Math.max(ARROW_WING.min, length * ARROW_WING.factor));
}

/** Başlangıç hedefe göre 48/28 kaydırılır (kısa oklarda 28, uzunlarda 48; geçmez). */
export function arrowStart(from: { x: number; y: number }, to: { x: number; y: number }): { x: number; y: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len <= 0) return { ...from };
  const off = Math.min(len, len > 96 ? ARROW_START_OFFSET.far : ARROW_START_OFFSET.near);
  return { x: Math.round(from.x + (dx / len) * off), y: Math.round(from.y + (dy / len) * off) };
}

/** Bir çizim tanımının süresi (ms). bilinmeyen türde varsayılan halka/kutu formülü. */
export function inkDurationMs(spec: { kind?: string; width?: number; height?: number; length?: number; from?: { x: number; y: number }; to?: { x: number; y: number }; r?: number; w?: number; h?: number }): number {
  const kind = spec.kind;
  const len = spec.length ?? (spec.from && spec.to ? Math.hypot(spec.to.x - spec.from.x, spec.to.y - spec.from.y) : 0);
  const w = spec.width ?? spec.w ?? (spec.r ? spec.r * 2 : 0);
  const h = spec.height ?? spec.h ?? (spec.r ? spec.r * 2 : 0);
  let sec: number;
  if (kind === "underline") sec = underlineDurationSec(len);
  else if (kind === "freehand") sec = freehandDurationSec(len);
  else if (kind === "arrow") sec = arrowBodyDurationSec(len) + ARROW_HEAD_DURATION_SEC;
  else sec = ringBoxDurationSec(w, h);
  return Math.max(1, Math.round(sec * 1000));
}

/** Güvenli alan: ev sahibi sınırları dx:3, dy:3 içe çekilmiş. */
export function safeRect(bounds: Rect, dx = 3, dy = 3): Rect {
  return insetRect(bounds, dx, dy);
}

/** Kart alanı: pencere + ekran görünür çerçevesi kesişimi, dx:12, dy:12 içe çekilmiş. */
export function cardAreaRect(windowRect: Rect, visibleScreen: Rect): Rect {
  return insetRect(intersectRect(windowRect, visibleScreen), 12, 12);
}

export type Rect = { x: number; y: number; width: number; height: number };

export function insetRect(r: Rect, dx: number, dy: number): Rect {
  const x = r.x + dx;
  const y = r.y + dy;
  return { x, y, width: Math.max(0, r.width - dx * 2), height: Math.max(0, r.height - dy * 2) };
}

export function intersectRect(a: Rect, b: Rect): Rect {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

export function overlapArea(a: Rect, b: Rect): number {
  const i = intersectRect(a, b);
  return i.width * i.height;
}

/** Kutu / halka: fit() ile güvenli alana sığdırılır, en az 16x16; halka kutudan 7, kutu 5 dışa. */
export function fitToSafe(r: Rect, safe: Rect, kind: InkKind = "highlightBox"): Rect {
  const out = kind === "targetRing" ? 7 : kind === "highlightBox" ? 5 : 0;
  let w = Math.max(16, r.width) + out * 2;
  let h = Math.max(16, r.height) + out * 2;
  let cx = r.x + r.width / 2;
  let cy = r.y + r.height / 2;
  w = Math.min(w, safe.width || w);
  h = Math.min(h, safe.height || h);
  const x = Math.min(Math.max(safe.x, cx - w / 2), Math.max(safe.x, safe.x + safe.width - w));
  const y = Math.min(Math.max(safe.y, cy - h / 2), Math.max(safe.y, safe.y + safe.height - h));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) };
}

/* ------------------------------ Cevap / aktivite kartı ------------------------------ */

/** Okuma süresi: karakter ≤28 ve kelime ≤4 → 3.8 sn; yoksa 2.4 + karakter/14, sınır 5–18 sn. */
export function readingDurationMs(text: string): number {
  const chars = String(text ?? "").trim().length;
  const words = String(text ?? "").trim().split(/\s+/).filter(Boolean).length;
  if (chars <= 28 && words <= 4) return 3800;
  const sec = Math.min(18, Math.max(5, 2.4 + chars / 14.0));
  return Math.round(sec * 1000);
}

export const ANSWER_CARD_MAX_WIDTH = 354;
export const ACTIVITY_CARD_MAX_WIDTH = 248;
export const ACTIVITY_CARD_MAX_HEIGHT = 76;

/** Cevap kartı: width min(354, cardArea.width), height cardArea.height; aktivite: min(248,...) x min(76,...). */
export function cardSize(cardArea: Rect, compact = false): { width: number; height: number } {
  if (compact) {
    return {
      width: Math.round(Math.min(ACTIVITY_CARD_MAX_WIDTH, Math.max(0, cardArea.width))),
      height: Math.round(Math.min(ACTIVITY_CARD_MAX_HEIGHT, Math.max(0, cardArea.height))),
    };
  }
  return { width: Math.round(Math.min(ANSWER_CARD_MAX_WIDTH, Math.max(0, cardArea.width))), height: Math.round(Math.max(0, cardArea.height)) };
}

export const PLACEMENT_PENALTY = { islandOverlap: 1e9, otherOverlapBase: 1000, gridMax: 12 } as const;

/** Ada + diğer kutulardan kaçınma cezası: ada 1e9, diğer kutu 1000 + çakışma alanı. */
export function placementPenalty(r: Rect, o: { island?: Rect | null; avoid?: Rect[]; target?: Rect; cardArea?: Rect }): number {
  let p = 0;
  if (o.island) {
    const ov = overlapArea(r, o.island);
    if (ov > 0) p += PLACEMENT_PENALTY.islandOverlap;
  }
  for (const b of o.avoid ?? []) {
    const ov = overlapArea(r, b);
    if (ov > 0) p += PLACEMENT_PENALTY.otherOverlapBase + ov;
  }
  if (o.target) {
    const ov = overlapArea(r, o.target);
    if (ov > 0) p += 50 + ov;
  }
  if (o.cardArea) {
    const outside = r.width * r.height - overlapArea(r, o.cardArea);
    if (outside > 0) p += 250 + outside;
  }
  return p;
}

/**
 * Kart yerleşimi (SpatialInk.position birebir):
 *  - ada ile çakışırsa 1e9, diğer kutularla çakışırsa 1000 + çakışma alanı
 *  - önce hedefin 4 ana yönü (sağ, sol, üst, alt), sonra ada + kutular çevresi, sonra 12x12 ızgara
 */
export function placeCard(input: {
  target: Rect;
  card: { width: number; height: number };
  island?: Rect | null;
  avoid?: Rect[];
  cardArea: Rect;
}): { x: number; y: number; penalty: number } {
  const { target, card, island, cardArea } = input;
  const avoid = (input.avoid ?? []).filter((b) => !(b.x === target.x && b.y === target.y && b.width === target.width && b.height === target.height));
  const clampX = (x: number) => Math.min(Math.max(cardArea.x, x), Math.max(cardArea.x, cardArea.x + cardArea.width - card.width));
  const clampY = (y: number) => Math.min(Math.max(cardArea.y, y), Math.max(cardArea.y, cardArea.y + cardArea.height - card.height));
  const g = 8;
  const candidates: { x: number; y: number }[] = [];
  candidates.push(
    { x: target.x + target.width + g, y: target.y + target.height / 2 - card.height / 2 },
    { x: target.x - card.width - g, y: target.y + target.height / 2 - card.height / 2 },
    { x: target.x + target.width / 2 - card.width / 2, y: target.y - card.height - g },
    { x: target.x + target.width / 2 - card.width / 2, y: target.y + target.height + g },
  );
  for (const box of [island, ...avoid].filter(Boolean) as Rect[]) {
    candidates.push(
      { x: box.x + box.width + g, y: box.y },
      { x: box.x - card.width - g, y: box.y },
      { x: box.x, y: box.y - card.height - g },
      { x: box.x, y: box.y + box.height + g },
    );
  }
  const n = PLACEMENT_PENALTY.gridMax;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      candidates.push({ x: cardArea.x + ((cardArea.width - card.width) * i) / n, y: cardArea.y + ((cardArea.height - card.height) * j) / n });
    }
  }
  let best = { x: clampX(Math.round(candidates[0].x)), y: clampY(Math.round(candidates[0].y)), penalty: Number.POSITIVE_INFINITY };
  for (const c of candidates) {
    const x = clampX(Math.round(c.x));
    const y = clampY(Math.round(c.y));
    const p = placementPenalty({ x, y, width: card.width, height: card.height }, { island, avoid, target, cardArea });
    if (p < best.penalty) best = { x, y, penalty: p };
    if (p === 0) break;
  }
  return best;
}

/** Serbest çizim: Catmull-Rom benzeri eğri, kontrol noktaları 1/6 kuralı ile. */
export function catmullRom(points: { x: number; y: number }[], samplesPerSegment = 8): { x: number; y: number }[] {
  const pts = points ?? [];
  if (pts.length < 2) return pts.map((p) => ({ x: p.x, y: p.y }));
  const out: { x: number; y: number }[] = [];
  const at = (i: number) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let s = 0; s < samplesPerSegment; s++) {
      const t = s / samplesPerSegment;
      const t2 = t * t;
      const t3 = t2 * t;
      const c2 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
      const c3 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
      const x = (1 - t) ** 3 * p1.x + 3 * (1 - t) ** 2 * t * c2.x + 3 * (1 - t) * t2 * c3.x + t3 * p2.x;
      const y = (1 - t) ** 3 * p1.y + 3 * (1 - t) ** 2 * t * c2.y + 3 * (1 - t) * t2 * c3.y + t3 * p2.y;
      out.push({ x: Math.round(x), y: Math.round(y) });
    }
  }
  out.push({ ...pts[pts.length - 1] });
  return out;
}
