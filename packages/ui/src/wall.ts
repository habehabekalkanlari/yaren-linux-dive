import { PRESENCE_PALETTES, type PresencePalette } from "./presenceLogic";

/**
 * Presence.html `landscape()` duvar resmi (birebir port): üstte gradyan, güneş ışıması,
 * 5 dalgalı katman, gren. Graphite paleti Yaren koyu temasıyla uyumlu varsayılandır.
 * Sadece görsel arka plan — etkileşim yok.
 */
export function paintWall(canvas: HTMLCanvasElement, paletteName: PresencePalette = "Graphite"): void {
  const c = canvas.getContext("2d");
  if (!c) return;
  const w = (canvas.width = Math.max(1, Math.round(canvas.clientWidth)));
  const h = (canvas.height = Math.max(1, Math.round(canvas.clientHeight)));
  const hues = PRESENCE_PALETTES[paletteName]?.wall ?? PRESENCE_PALETTES.Graphite.wall;
  let r = 392;
  const rand = () => {
    r = (Math.imul(r, 1664525) + 1013904223) | 0;
    return (r >>> 0) / 4294967296;
  };
  const { sin, cos } = Math;

  c.setTransform(1, 0, 0, 1, 0, 0);
  c.scale(w, h);

  const grad = c.createLinearGradient(0, 0, 0, 1);
  grad.addColorStop(0, hues[0]);
  grad.addColorStop(0.4, hues[1]);
  grad.addColorStop(0.7, hues[2]);
  grad.addColorStop(1, hues[3]);
  c.fillStyle = grad;
  c.fillRect(0, 0, 1, 1);

  const sun = c.createRadialGradient(0.24, 0.52, 0, 0.24, 0.52, 0.45);
  sun.addColorStop(0, "#fff3cf99");
  sun.addColorStop(1, "#ffdfb700");
  c.fillStyle = sun;
  c.fillRect(0, 0, 1, 1);

  const y0 = 0.46;
  const qs: ((z: number) => number)[] = [
    (z) => -0.1 * z + 0.046 * sin(12 * z + 1),
    (z) => 0.13 * sin(z * 5 + 0.3) - 0.1 * z,
    (z) => 0.105 * cos(5 * z - 0.25) + 0.01,
    (z) => -0.12 * cos(4 * z + 0.55) - 0.03,
    (z) => 0.105 * sin(5 * z + 0.6),
  ];
  const steps = Math.max(60, Math.round(w / 4));
  for (let i = 0; i < 5; i++) {
    const path = new Path2D();
    path.moveTo(0, 1);
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const y =
        y0 +
        0.108 * i +
        qs[i](u) +
        0.018 * sin(16 * u + 3 * i) +
        0.009 * sin(31 * u + 7 * i) +
        0.003 * sin(97 * u + 2 * i) +
        0.002 * cos(161 * u + i) +
        rand() * 0.003;
      path.lineTo(u, y);
    }
    path.lineTo(1, 1);
    path.closePath();
    const g = c.createLinearGradient(0.25, y0 + 0.108 * i - 0.16, 0.34, y0 + 0.108 * i + 0.21);
    g.addColorStop(0, hues[i + 3]);
    g.addColorStop(1, hues[Math.min(7, i + 4)]);
    c.fillStyle = g;
    c.fill(path);
  }

  // gren (noise) — tek seferlik, küçük genlik
  try {
    const img = c.getImageData(0, 0, w, h);
    const px = img.data;
    for (let i = 0; i < px.length; i += 4) {
      const v = (rand() + rand() - 1) * 12;
      px[i] += v;
      px[i + 1] += v;
      px[i + 2] += v;
    }
    c.putImageData(img, 0, 0);
  } catch { /* tuval/bağlam yoksa duvar kağıdı efekti atlanır */ }
}
