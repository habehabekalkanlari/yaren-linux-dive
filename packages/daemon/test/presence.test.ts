import { describe, expect, test } from "bun:test";
import {
  DOCK,
  GLIDE_QUIET,
  GLIDE_STROKES,
  GLIDE_TILT_DEG,
  ISLAND_SURFACE,
  MARK_FRAME_SIZE,
  PRESENCE_PALETTES,
  DEFAULT_PRESENCE_PALETTE,
  glideMarkGeometry,
  glideLineLengths,
  micEnvelope,
  earEventToPresence,
  mascotStateToPresence,
  islandClickMode,
  dockZoom,
} from "../../ui/src/presenceLogic";

describe("Tasarım — Presence (7 çizgi, paletler, ada hareketi)", () => {
  test("7 çizgi koordinatları, tilt 22°, sessiz uzunluklar ve çerçeve birebir", () => {
    expect(GLIDE_STROKES).toEqual([
      [5, 29, 42],
      [24, 11, 78],
      [43, 3, 94],
      [62, 9, 30],
      [62, 61, 30],
      [81, 23, 16],
      [81, 61, 16],
    ]);
    expect(GLIDE_TILT_DEG).toBe(22);
    expect(GLIDE_QUIET).toEqual([5, 7.5, 11, 14, 11, 7.5, 5]);
    expect(MARK_FRAME_SIZE).toBe(64);
    expect(DOCK).toMatchObject({ height: 44, width: 56, liveWidth: 146, radius: 48, zoom: 2, smallZoom: 1.5, smallWidth: 370 });
  });

  test("unfolding formülleri birebir: spread, close, align, scale, angle", () => {
    const closed = glideMarkGeometry(0, 0, 0);
    expect(closed.spread).toBe(0);
    expect(closed.close).toBe(0);
    expect(closed.align).toBe(0);
    expect(closed.scale).toBeCloseTo(0.29, 6);
    expect(closed.angle).toBe(22);
    const open = glideMarkGeometry(1, 0, 0);
    expect(open.spread).toBeCloseTo(1, 9); // 1*(2-1)
    expect(open.close).toBeCloseTo(1, 9); // (1-0.32)/0.68
    expect(open.align).toBeCloseTo(1, 9);
    expect(open.angle).toBe(0);
    expect(open.scale).toBeCloseTo(0.29, 6); // emphasis=0, lift=sin(0)=0
    expect(glideMarkGeometry(0.66, 0, 0).close).toBeCloseTo(0.5, 6); // (0.66-0.32)/0.68
    expect(glideMarkGeometry(0.2, 0, 0).close).toBe(0);
    expect(glideMarkGeometry(1, 0, 1).scale).toBeCloseTo(0.29 + 0.012, 6); // emphasis=1
    expect(glideMarkGeometry(1, Math.PI / 2.8, 0).lift).toBeCloseTo(1, 5);
  });

  test("ses zarfı: sessizde yavaş sönüm, ünsüzde hızlı atak; 7 çizgi uzunluğu", () => {
    const attack = micEnvelope([1, 1, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0]);
    expect(attack.every((v) => Math.abs(v - 0.7) < 1e-9)).toBe(true);
    const decay = micEnvelope([0, 0, 0, 0, 0, 0, 0], [1, 1, 1, 1, 1, 1, 1]);
    expect(decay.every((v) => Math.abs(v - 0.88) < 1e-9)).toBe(true);
    expect(glideLineLengths(null, 0)).toEqual([...GLIDE_QUIET]);
    expect(glideLineLengths([1, 1, 1, 1, 1, 1, 1], 0)[3]).toBeGreaterThan(GLIDE_QUIET[3]);
  });

  test("paletler aynen: Dusk / Mist / Graphite (varsayılan Graphite)", () => {
    expect(DEFAULT_PRESENCE_PALETTE).toBe("Graphite");
    expect(PRESENCE_PALETTES.Dusk.swatch).toBe("#f4c5a1");
    expect(PRESENCE_PALETTES.Mist.swatch).toBe("#b7c2b3");
    expect(PRESENCE_PALETTES.Graphite.swatch).toBe("#454144");
    expect(PRESENCE_PALETTES.Dusk.wall).toEqual(["#af9694", "#efd2b8", "#ffdcac", "#c69780", "#8d6460", "#5c4144", "#3a2a31", "#241e27"]);
    expect(PRESENCE_PALETTES.Mist.wall).toEqual(["#9cadab", "#d4d8c9", "#ebe5cd", "#99aca1", "#6b837b", "#435f57", "#253b36", "#172927"]);
    expect(PRESENCE_PALETTES.Graphite.wall).toEqual(["#32323a", "#655f69", "#928087", "#574e5d", "#403a47", "#2b2a33", "#1c1b23", "#14151b"]);
  });

  test("cam yüzey değerleri birebir: rgba(32,32,32,.72), kenarlık 0.36→0.12→0.21, 0.75, idle 0.68", () => {
    expect(ISLAND_SURFACE.fill).toBe("rgba(32,32,32,.72)");
    expect(ISLAND_SURFACE.borderStops).toEqual([0.36, 0.12, 0.21]);
    expect(ISLAND_SURFACE.borderWidth).toBe(0.75);
    expect(ISLAND_SURFACE.idleOpacity).toBe(0.68);
    expect(ISLAND_SURFACE.highContrastWidth).toBe(1);
  });

  test("Presence durumları maskot durumlarından ayrı: ear/maskot → idle/listen/voice; tık açar/kapar; zoom", () => {
    expect(earEventToPresence("ready")).toBe("listen");
    expect(earEventToPresence("update")).toBe("voice");
    expect(earEventToPresence("final")).toBe("idle");
    expect(mascotStateToPresence("listening")).toBe("listen");
    expect(mascotStateToPresence("working")).toBe("voice");
    expect(mascotStateToPresence("sleep")).toBe("idle");
    expect(islandClickMode("idle")).toBe("voice");
    expect(islandClickMode("voice")).toBe("idle");
    expect(dockZoom(300)).toBe(1.5);
    expect(dockZoom(500)).toBe(2);
    expect(dockZoom(300, true)).toBe(1);
  });
});
