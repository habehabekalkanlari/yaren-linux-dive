import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeRng } from "./nn";

export const IMG_SIZE = 32;
export const IMG_DIM = IMG_SIZE * IMG_SIZE * 3;

export type RawImages = {
  n: number;
  data: Uint8Array;
  meta: { labels?: number[]; source?: string; kind?: string; classes?: string[]; [k: string]: unknown };
};

/** fetch-data.py çıktısı: <ad>.bin (n × 32×32×3 uint8 RGB) + <ad>.json. */
export function loadRawImages(dir: string, name: string): RawImages {
  const jsonPath = join(dir, `${name}.json`);
  const binPath = join(dir, `${name}.bin`);
  if (!existsSync(jsonPath) || !existsSync(binPath))
    throw new Error(`veri seti yok: ${jsonPath} — önce: python3 packages/daemon/src/lewm-mini/fetch-data.py`);
  const meta = JSON.parse(readFileSync(jsonPath, "utf8"));
  const data = new Uint8Array(readFileSync(binPath));
  if (data.length !== meta.n * IMG_DIM) throw new Error(`${name}: boyut uyuşmuyor (${data.length} ≠ ${meta.n}×${IMG_DIM})`);
  return { n: meta.n, data, meta };
}

/** uint8 RGB → (x/255 − 0.5) normalize Float64Array (3072). */
export function toInput(r: RawImages, index: number, out?: Float64Array): Float64Array {
  const res = out ?? new Float64Array(IMG_DIM);
  const off = index * IMG_DIM;
  for (let i = 0; i < IMG_DIM; i++) res[i] = r.data[off + i] / 255 - 0.5;
  return res;
}

/** Ekran kaydırma: görüntüyü (dx,dy) piksel kaydır; boşluklar gri (norm 0) doldurulur. */
export function shiftImage(img: Float64Array, dx: number, dy: number): Float64Array {
  const out = new Float64Array(IMG_DIM); // 0 = gri (ham 0.5)
  for (let y = 0; y < IMG_SIZE; y++) {
    for (let x = 0; x < IMG_SIZE; x++) {
      const sx = x - dx;
      const sy = y - dy;
      if (sx < 0 || sy < 0 || sx >= IMG_SIZE || sy >= IMG_SIZE) continue;
      const src = (sy * IMG_SIZE + sx) * 3;
      const dst = (y * IMG_SIZE + x) * 3;
      out[dst] = img[src];
      out[dst + 1] = img[src + 1];
      out[dst + 2] = img[src + 2];
    }
  }
  return out;
}

/** "Ekran → sonraki kare" çifti: x (kare), a (kaydırma dx,dy), xn (kaydırılmış kare). */
export type ScreenPair = { x: Float64Array; xn: Float64Array; a: Float64Array; dx: number; dy: number };

/**
 * Hazır görüntülerden "ekran kaydırma" çiftleri üretir: eylem (dx,dy) → sonraki kare = kaydırılmış kare.
 * (LeWM'de zaman serisi veri seti; mini sürümde hazır görüntü seti + kaydırma eylemi ile aynı yapı kurulur.)
 */
export function buildScreenPairs(
  r: RawImages,
  opts: { indices?: number[]; perImage?: number; maxShift?: number; seed?: number } = {},
): ScreenPair[] {
  const per = opts.perImage ?? 2;
  const ms = opts.maxShift ?? 2;
  const rng = makeRng(opts.seed ?? 123);
  const idxs = opts.indices ?? Array.from({ length: r.n }, (_, i) => i);
  const acts: [number, number][] = [];
  for (let dy = -ms; dy <= ms; dy++) for (let dx = -ms; dx <= ms; dx++) if (dx !== 0 || dy !== 0) acts.push([dx, dy]);
  const pairs: ScreenPair[] = [];
  for (const i of idxs) {
    const img = toInput(r, i);
    const start = Math.floor(rng() * acts.length);
    for (let k = 0; k < per; k++) {
      const [dx, dy] = acts[(start + k * 3) % acts.length];
      pairs.push({ x: img.slice(), xn: shiftImage(img, dx, dy), a: Float64Array.from([dx, dy]), dx, dy });
    }
  }
  return pairs;
}

/** Seçili çiftleri tek typed-array batch'e paketle (x: B×3072, xn: B×3072, a: B×2). */
export function packBatch(pairs: ScreenPair[], ids: number[]): { x: Float64Array; xn: Float64Array; a: Float64Array; B: number } {
  const B = ids.length;
  const x = new Float64Array(B * IMG_DIM);
  const xn = new Float64Array(B * IMG_DIM);
  const a = new Float64Array(B * 2);
  for (let j = 0; j < B; j++) {
    const p = pairs[ids[j]];
    x.set(p.x, j * IMG_DIM);
    xn.set(p.xn, j * IMG_DIM);
    a[j * 2] = p.a[0];
    a[j * 2 + 1] = p.a[1];
  }
  return { x, xn, a, B };
}