/**
 * Presence — Cloudglide ada hareket çalışmasının (Presence.html + LiquidGlassHelpers.swift)
 * birebir saf mantığı. Sayılar dosyadaki gibidir: koordinatlar, tilt 22°, sessiz uzunluklar,
 * unfolding formülleri, palet renkleri. Elektron/DOM yok — bun test ile test edilir.
 */

/** GlideMark.strokes: [x, y, uzunluk] — 7 çizgi (birebir). */
export const GLIDE_STROKES: readonly [number, number, number][] = [
  [5, 29, 42],
  [24, 11, 78],
  [43, 3, 94],
  [62, 9, 30],
  [62, 61, 30],
  [81, 23, 16],
  [81, 61, 16],
];
export const GLIDE_TILT_DEG = 22;
/** Sessiz (quiet) uzunluklar (birebir). */
export const GLIDE_QUIET: readonly number[] = [5, 7.5, 11, 14, 11, 7.5, 5];
export const MARK_FRAME_SIZE = 64;
export const DOCK = { height: 44, width: 56, liveWidth: 146, radius: 48, zoom: 2, smallZoom: 1.5, smallWidth: 370 };
export const DOCK_BACKGROUND = "#131315f7";
export const DOCK_SHADOW = "0 8px 16px #150d161c, 0 2px 4px #10081522, inset 0 0 0 .6px #ffffff2a";
export const DOCK_TRANSITION = "width .36s cubic-bezier(.18,.76,.22,1), transform .36s cubic-bezier(.18,.76,.22,1)";
export const DOCK_ACTIVE_SCALE = 0.98;

export type PresencePalette = "Dusk" | "Mist" | "Graphite";
export const PRESENCE_PALETTE_NAMES: PresencePalette[] = ["Dusk", "Mist", "Graphite"];
export const DEFAULT_PRESENCE_PALETTE: PresencePalette = "Graphite"; // Yaren koyu tema ile uyumlu (dosyadaki 3. palet)

export const PRESENCE_PALETTES: Record<PresencePalette, { swatch: string; wall: readonly string[] }> = {
  Dusk: { swatch: "#f4c5a1", wall: ["#af9694", "#efd2b8", "#ffdcac", "#c69780", "#8d6460", "#5c4144", "#3a2a31", "#241e27"] },
  Mist: { swatch: "#b7c2b3", wall: ["#9cadab", "#d4d8c9", "#ebe5cd", "#99aca1", "#6b837b", "#435f57", "#253b36", "#172927"] },
  Graphite: { swatch: "#454144", wall: ["#32323a", "#655f69", "#928087", "#574e5d", "#403a47", "#2b2a33", "#1c1b23", "#14151b"] },
};

/** Ada cam yüzeyi (LiquidGlassHelpers.swift → IslandSurface; Electron karşılığı). */
export const ISLAND_SURFACE = {
  fill: "rgba(32,32,32,.72)", // mevcut değer: rgba(32,32,32,.72) + backdrop-blur
  fillOpaque: "#202020",
  borderStops: [0.36, 0.12, 0.21] as const, // white 0.36 → 0.12 → 0.21 lineWidth 0.75
  borderWidth: 0.75,
  idleOpacity: 0.68,
  highContrastBorder: "rgba(255,255,255,.72)",
  highContrastWidth: 1,
};

export type PresenceMode = "idle" | "listen" | "voice";
export const PRESENCE_MODES: PresenceMode[] = ["idle", "listen", "voice"];
export const PRESENCE_STATE_LABEL: Record<PresenceMode, string> = { idle: "Idle", listen: "Listen", voice: "Voice" };

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/**
 * GlideMark açılma geometrisi (birebir Presence.html):
 *   spread = open*(2-open)
 *   close  = max(0,(open-0.32)/0.68)
 *   align  = close*close*(3-2*close)
 *   lift   = sin(1.4*phase)
 *   scale  = 0.29 + 0.005*lift + 0.012*emphasis
 *   angle  = tilt*(1-open)
 */
export function glideMarkGeometry(open: number, phase: number, emphasis = 0) {
  const o = clamp01(open);
  const spread = o * (2 - o);
  const close = Math.max(0, (o - 0.32) / 0.68);
  const align = close * close * (3 - 2 * close);
  const lift = Math.sin(1.4 * phase);
  const scale = 0.29 + 0.005 * lift + 0.012 * emphasis;
  const angle = GLIDE_TILT_DEG * (1 - o);
  return { open: o, spread, close, align, lift, scale, angle };
}

/** Ses enerjisi: 7 örnekli sinyal, merkezden dışa yayılır; sessizde yavaş sönüm, ünsüzde hızlı atak. */
export const MIC_ENVELOPE = {
  order: [3, 2, 4, 1, 5, 0, 6], // merkezden dışa çizgi sırası (3 = orta çizgi)
  attack: 0.7, // ünsüz: hızlı atak
  decay: 0.12, // sessiz: yavaş sönüm
} as const;

/** Tek adımda 7 çizgili enerji zarfını günceller (samples çizgi sırasıyla 0..6). */
export function micEnvelope(samples: readonly number[] | null | undefined, prev: readonly number[] | null | undefined, dt = 1): number[] {
  const out = new Array<number>(7).fill(0);
  for (let i = 0; i < 7; i++) {
    const target = clamp01(samples?.[i] ?? 0);
    const before = clamp01(prev?.[i] ?? 0);
    const k = clamp01((target > before ? MIC_ENVELOPE.attack : MIC_ENVELOPE.decay) * dt);
    out[i] = before + (target - before) * k;
  }
  return out;
}

/** 7 çizginin o anki uzunlukları: sessiz uzunluk + enerji (açılmışken daha çok). */
export function glideLineLengths(energy: readonly number[] | null | undefined, open = 0): number[] {
  const o = clamp01(open);
  return GLIDE_QUIET.map((q, i) => {
    const e = clamp01(energy?.[i] ?? 0);
    return Number((q + e * (GLIDE_STROKES[i][2] / 24) * (0.4 + 0.6 * o)).toFixed(2));
  });
}

/** Kulak (Earlybird) olayı → Presence durumu. Maskot durumlarından ayrıdır. */
export function earEventToPresence(ev: string): PresenceMode {
  if (ev === "ready") return "listen";
  if (ev === "update") return "voice";
  return "idle";
}

/** Maskot durumu → Presence durumu (ada göstergesi maskot durumunu yansıtır). */
export function mascotStateToPresence(state: string | null | undefined): PresenceMode {
  if (state === "listening") return "listen";
  if (state === "working") return "voice";
  return "idle";
}

/** Ada tıklaması: mod varsa 0 (idle), yoksa 2 (voice) — Presence.html birebir. */
export function islandClickMode(mode: PresenceMode): PresenceMode {
  return mode === "idle" ? "voice" : "idle";
}

/** Sahne ölçeği: sahne genişliği < 370 ise 1.5×, yoksa 2×; `actual` (1×) gerçek boyuta geçirir. */
export function dockZoom(stageWidth: number, actual = false): number {
  if (actual) return 1;
  return stageWidth < DOCK.smallWidth ? DOCK.smallZoom : DOCK.zoom;
}

/** 7 çizginin SVG path'i (MarkFrame 64x64, tilt açısı uygulanmış). */
export function glideMarkPaths(open: number, energy?: readonly number[] | null): string[] {
  const geo = glideMarkGeometry(open, 0);
  const lens = glideLineLengths(energy, open);
  return GLIDE_STROKES.map(([x0, y0, strokeLen], i) => {
    const len = strokeLen * (lens[i] / Math.max(1, GLIDE_QUIET[i]));
    const r = (geo.angle * Math.PI) / 180;
    const x1 = x0 + Math.cos(r) * len;
    const y1 = y0 + Math.sin(r) * len;
    return `M ${x0} ${y0} L ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  });
}
