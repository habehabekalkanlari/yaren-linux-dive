import { useEffect, useRef } from "react";
import { api } from "../api";
import { DEFAULT_PRESENCE_PALETTE, PRESENCE_PALETTES, type PresencePalette } from "../presenceLogic";
import { paintWall } from "../wall";

/** Dashboard arka planı: Presence.html Graphite duvar resmi (sadece görsel; pointer-events yok). */
export function DashboardWall() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let palette: PresencePalette = DEFAULT_PRESENCE_PALETTE;
    let disposed = false;
    const paint = () => {
      if (!disposed) paintWall(canvas, palette);
    };
    api<{ island?: { palette?: PresencePalette } }>("/settings")
      .then((s) => {
        if (s.island?.palette && PRESENCE_PALETTES[s.island.palette]) palette = s.island.palette;
        paint();
      })
      .catch(() => paint());
    paint();
    window.addEventListener("resize", paint);
    return () => {
      disposed = true;
      window.removeEventListener("resize", paint);
    };
  }, []);
  return <canvas ref={ref} className="dash-wall" aria-hidden="true" />;
}
