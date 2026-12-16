import { describe, expect, test } from "bun:test";
import {
  INK_DEFAULT_COLOR,
  INK_KINDS,
  parseInkColor,
  ringBoxDurationSec,
  underlineDurationSec,
  freehandDurationSec,
  arrowBodyDurationSec,
  ARROW_HEAD_DURATION_SEC,
  arrowWing,
  arrowStart,
  inkDurationMs,
  safeRect,
  cardAreaRect,
  fitToSafe,
  readingDurationMs,
  cardSize,
  placeCard,
  placementPenalty,
  overlapArea,
  catmullRom,
} from "../../ui/src/spatialInk";

describe("Tasarım — SpatialInk (renk, süre, kart, yerleşim)", () => {
  test("renk: #RRGGBB / #RRGGBBAA; geçersizse #F7D96E (247,217,110)", () => {
    expect(INK_DEFAULT_COLOR).toBe("#F7D96E");
    expect(parseInkColor("yok")).toEqual({ hex: "#F7D96E", r: 247, g: 217, b: 110, a: 1 });
    expect(parseInkColor("#ff7b00")).toEqual({ hex: "#FF7B00", r: 255, g: 123, b: 0, a: 1 });
    expect(parseInkColor("#11223380")).toMatchObject({ hex: "#112233", r: 17, g: 34, b: 51, a: 0.502 });
    expect(INK_KINDS).toEqual(["highlightBox", "targetRing", "arrow", "callout", "underline", "freehand", "platter"]);
  });

  test("süre formülleri birebir (kutu/halka, alt çizgi, serbest, ok gövde+baş 0.15)", () => {
    expect(ringBoxDurationSec(100, 50)).toBeCloseTo(0.34 + 150 / 950, 6);
    expect(ringBoxDurationSec(1000, 1000)).toBe(0.78);
    expect(underlineDurationSec(200)).toBeCloseTo(0.18 + 200 / 1050, 6);
    expect(underlineDurationSec(1000)).toBe(0.55);
    expect(freehandDurationSec(300)).toBeCloseTo(0.14 + 300 / 950, 6);
    expect(freehandDurationSec(2000)).toBe(0.95);
    expect(arrowBodyDurationSec(400)).toBeCloseTo(0.2 + 400 / 1100, 6);
    expect(arrowBodyDurationSec(5000)).toBe(0.6);
    expect(ARROW_HEAD_DURATION_SEC).toBe(0.15);
    expect(inkDurationMs({ kind: "arrow", from: { x: 0, y: 0 }, to: { x: 100, y: 0 } })).toBe(Math.round((arrowBodyDurationSec(100) + 0.15) * 1000));
    expect(inkDurationMs({ kind: "ring", r: 26 })).toBe(Math.round(ringBoxDurationSec(52, 52) * 1000));
  });

  test("ok: kanat min(18,max(8,len*0.27)), başlangıç 48/28 kaydırılır", () => {
    expect(arrowWing(10)).toBe(8);
    expect(arrowWing(50)).toBeCloseTo(13.5, 5);
    expect(arrowWing(100)).toBe(18);
    expect(arrowStart({ x: 0, y: 0 }, { x: 50, y: 0 })).toEqual({ x: 28, y: 0 });
    expect(arrowStart({ x: 0, y: 0 }, { x: 300, y: 0 })).toEqual({ x: 48, y: 0 });
    expect(arrowStart({ x: 0, y: 0 }, { x: 10, y: 0 })).toEqual({ x: 10, y: 0 });
  });

  test("güvenli alan ve kutu/halka fit: dx:3, min 16x16, halka +7, kutu +5", () => {
    expect(safeRect({ x: 0, y: 0, width: 100, height: 80 })).toEqual({ x: 3, y: 3, width: 94, height: 74 });
    expect(cardAreaRect({ x: 0, y: 0, width: 800, height: 600 }, { x: 400, y: 0, width: 800, height: 600 })).toEqual({ x: 412, y: 12, width: 376, height: 576 });
    const safe = { x: 0, y: 0, width: 500, height: 400 };
    expect(fitToSafe({ x: 40, y: 40, width: 30, height: 20 }, safe, "highlightBox")).toMatchObject({ x: 35, y: 35, width: 40, height: 30 });
    expect(fitToSafe({ x: 40, y: 40, width: 30, height: 20 }, safe, "targetRing")).toMatchObject({ x: 33, y: 33, width: 44, height: 34 });
    const tiny = fitToSafe({ x: 40, y: 40, width: 2, height: 2 }, safe, "callout");
    expect(tiny.width).toBeGreaterThanOrEqual(16);
    expect(tiny.height).toBeGreaterThanOrEqual(16);
  });

  test("kart: okuma süresi 3.8 sn / 2.4+karakter/14 (5–18 sn); boyut 354 / 248x76", () => {
    expect(readingDurationMs("aç")).toBe(3800);
    expect(readingDurationMs("dört kelime burada")).toBe(3800);
    const mid = "bir ".repeat(10).trim();
    expect(readingDurationMs(mid)).toBe(Math.round((2.4 + mid.length / 14) * 1000));
    expect(readingDurationMs("x".repeat(300))).toBe(18000);
    expect(cardSize({ x: 0, y: 0, width: 1000, height: 700 })).toEqual({ width: 354, height: 700 });
    expect(cardSize({ x: 0, y: 0, width: 200, height: 700 })).toEqual({ width: 200, height: 700 });
    expect(cardSize({ x: 0, y: 0, width: 1000, height: 700 }, true)).toEqual({ width: 248, height: 76 });
  });

  test("yerleşim cezaları: ada 1e9, diğer kutu 1000+alan; placeCard adanın üstüne binmez", () => {
    const cardArea = { x: 12, y: 12, width: 2280, height: 1272 };
    const island = { x: 868, y: 1100, width: 568, height: 216 };
    expect(placementPenalty({ x: 900, y: 1150, width: 200, height: 100 }, { island })).toBe(1e9);
    expect(placementPenalty({ x: 900, y: 1100, width: 200, height: 100 }, { avoid: [{ x: 1000, y: 1100, width: 100, height: 50 }] })).toBe(1000 + 100 * 50);
    const target = { x: 1100, y: 600, width: 120, height: 40 };
    const card = { width: 354, height: 120 };
    const pos = placeCard({ target, card, island, cardArea });
    expect(pos.penalty).toBeLessThan(1e9);
    expect(overlapArea({ x: pos.x, y: pos.y, width: card.width, height: card.height }, island)).toBe(0);
  });

  test("serbest çizim eğrisi: uçlar korunur, ara noktalar üretilir", () => {
    const curve = catmullRom([{ x: 0, y: 0 }, { x: 50, y: 20 }, { x: 100, y: 0 }], 4);
    expect(curve[0]).toEqual({ x: 0, y: 0 });
    expect(curve[curve.length - 1]).toEqual({ x: 100, y: 0 });
    expect(curve.length).toBe(9);
  });
});
