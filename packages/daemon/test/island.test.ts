import { describe, expect, test } from "bun:test";
import {
  ISLAND,
  islandWindowSize,
  visualRect,
  presetPosition,
  clampIslandPosition,
  snapCenterX,
  snapVertical,
  canStartDrag,
  dragThresholdExceeded,
  escapeDragPosition,
  nearTopEdge,
  bloomDirection,
  islandFocusPolicy,
  expandPositionAnchor,
} from "../../desktop/island-policy.mjs";

const AREA = { x: 0, y: 0, width: 2304, height: 1296 };

describe("Tasarım — Ada (Floating Island) ölçüleri ve davranışı", () => {
  test("ölçüler birebir: 568 / 216 / 368, hap 240x40, alt 86, üst 90, edgePadding 10, margin 22/10", () => {
    expect(ISLAND.panelWidth).toBe(568);
    expect(ISLAND.collapsedHeight).toBe(216);
    expect(ISLAND.expandedHeight).toBe(368);
    expect(ISLAND.collapsedVisualWidth).toBe(240);
    expect(ISLAND.collapsedVisualHeight).toBe(40);
    expect(ISLAND.collapsedBottomPadding).toBe(86);
    expect(ISLAND.collapsedTopHeadroom).toBe(90);
    expect(ISLAND.collapsedBottomPadding + ISLAND.collapsedVisualHeight + ISLAND.collapsedTopHeadroom).toBe(ISLAND.collapsedHeight);
    expect(ISLAND.edgePadding).toBe(10);
    expect(ISLAND.bottomMargin).toBe(22);
    expect(ISLAND.topMargin).toBe(10);
    expect(ISLAND.centerSnapThreshold).toBe(18);
    expect(ISLAND.verticalSnapThreshold).toBe(14);
    expect(ISLAND.dragActivationThreshold).toBe(5.0);
    expect(ISLAND.dragStripHeight).toBe(62);
    expect(ISLAND.topEdgeFlipThreshold).toBe(96);
    expect(islandWindowSize(false)).toEqual({ width: 568, height: 216 });
    expect(islandWindowSize(true)).toEqual({ width: 568, height: 368 });
    expect(visualRect(false)).toEqual({ x: 164, y: 90, width: 240, height: 40 });
  });

  test("varsayılan preset bottomCenter (merkez X, altta 22 boşluk); topCenter üstte 10", () => {
    expect(presetPosition("bottomCenter", AREA, false)).toEqual({ x: (2304 - 568) / 2, y: 1296 - 216 - 22 });
    expect(presetPosition("bottomCenter", AREA, true)).toEqual({ x: (2304 - 568) / 2, y: 1296 - 368 - 22 });
    expect(presetPosition("topCenter", AREA, false)).toEqual({ x: (2304 - 568) / 2, y: 10 });
    expect(ISLAND.presets).toEqual(["bottomCenter", "topCenter"]);
  });

  test("taşma: şeffaf pay ekran kenarını aşabilir, görünür hap içeride kalır", () => {
    expect(clampIslandPosition({ x: 868, y: -500 }, AREA, false)).toEqual({ x: 868, y: -90 });
    expect(clampIslandPosition({ x: 868, y: 9999 }, AREA, false)).toEqual({ x: 868, y: 1166 });
    expect(clampIslandPosition({ x: -9999, y: 500 }, AREA, false).x).toBe(-164);
    expect(clampIslandPosition({ x: 9999, y: 500 }, AREA, false).x).toBe(2304 - 164 - 240);
    expect(clampIslandPosition({ x: -999, y: -999 }, AREA, true)).toEqual({ x: 10, y: 0 });
    expect(clampIslandPosition({ x: 9999, y: 9999 }, AREA, true)).toEqual({ x: 2304 - 568 - 10, y: 1296 - 368 });
  });

  test("manyetik merkez snap 18, dikey snap 14; eşik dışında snap yok", () => {
    const center = (2304 - 568) / 2; // 868
    expect(snapCenterX(center + 18, AREA)).toEqual({ x: center, snapped: true });
    expect(snapCenterX(center - 18, AREA)).toEqual({ x: center, snapped: true });
    expect(snapCenterX(center + 19, AREA)).toEqual({ x: center + 19, snapped: false });
    const bottomY = 1296 - 216 - 22;
    expect(snapVertical(bottomY + 14, AREA, false)).toEqual({ y: bottomY, snapped: true });
    expect(snapVertical(bottomY + 15, AREA, false)).toEqual({ y: bottomY + 15, snapped: false });
    expect(snapVertical(10 + 14, AREA, false)).toEqual({ y: 10, snapped: true });
  });

  test("sürükleme: 5.0 eşiği, çökmüşte her yer / genişlemişte üst 62 / onay beklerken YOK; Esc başlangıca döner", () => {
    expect(dragThresholdExceeded(3, 4)).toBe(true); // hypot 5
    expect(dragThresholdExceeded(2, 2)).toBe(false);
    expect(canStartDrag({ expanded: false, localY: 200 })).toBe(true);
    expect(canStartDrag({ expanded: true, localY: 62 })).toBe(true);
    expect(canStartDrag({ expanded: true, localY: 63 })).toBe(false);
    expect(canStartDrag({ expanded: false, pendingConfirmation: true })).toBe(false);
    expect(escapeDragPosition({ x: 100, y: 200 })).toEqual({ x: 100, y: 200 });
  });

  test("üst kenar eşiği 96 → bloom yönü çevrilir; odak yalnız composer; genişleme çapası", () => {
    expect(nearTopEdge(0, AREA)).toBe(true);
    expect(nearTopEdge(95, AREA)).toBe(true);
    expect(nearTopEdge(96, AREA)).toBe(false);
    expect(bloomDirection(10, AREA)).toBe("below");
    expect(bloomDirection(500, AREA)).toBe("above");
    expect(islandFocusPolicy("composer")).toEqual({ allowKeyFocus: true, canBecomeMain: false, restorePreviousOnClose: true });
    expect(islandFocusPolicy("collapsed").allowKeyFocus).toBe(false);
    expect(islandFocusPolicy("settings").allowKeyFocus).toBe(false);
    expect(expandPositionAnchor({ x: 868, y: 1000 }, "bottomCenter", AREA, true)).toEqual({ x: 868, y: 1296 - 368 - 22 });
    expect(expandPositionAnchor({ x: 868, y: 500 }, "topCenter", AREA, true)).toEqual({ x: 868, y: 10 });
  });
});
