import { GLIDE_STROKES } from "../presenceLogic";

/**
 * Cloudglide GlideMark — 7 yuvarlatılmış çubuk, 22° eğim (LiquidGlassHelpers.swift birebir).
 * Yalnızca görsel/aria-hidden; `live` iken çubuklar nefes alır (Presence.html taraması).
 */
export function GlideMark({ size = 22, live = false, className = "" }: { size?: number; live?: boolean; className?: string }) {
  return (
    <svg className={`glide-mark ${live ? "live" : ""} ${className}`} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <g transform="rotate(22 50 50)" fill="currentColor">
        {GLIDE_STROKES.map(([x, y, h], i) => (
          <rect key={i} x={x} y={y} width={15} height={h} rx={7.5} />
        ))}
      </g>
    </svg>
  );
}
