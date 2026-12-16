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

/* ------------------------------ ADIM 3: dikkat dağıtıcı (titreme + gezgin cisim) ------------------------------ */

export type DistractOpts = {
  flicker?: number; // her piksele eklenen rastgele titreme genliği (normalize uzay, varsayılan 0.12)
  objectSize?: number; // gezgin cismin kenar uzunluğu (piksel, varsayılan 5)
  objectAmp?: number; // cismin parlaklık genliği (varsayılan 0.45)
};

const clampPx = (v: number) => (v < -0.5 ? -0.5 : v > 0.5 ? 0.5 : v);

/**
 * Dikkat dağıtıcılı kare çifti üretir (girdi: normalize edilmiş 32×32 RGB kare).
 *  - `baseImg` üzerine HER ÇAĞRIDA farklı rastgele titreme (i.i.d. gürültü) eklenir,
 *  - rastgele konumda parlak bir "gezgin cisim" (kare blok) boyanır,
 *  - `xn` = bu bozulmuş karenin (dx,dy) kadar kaydırılmışı → **aynı aksiyon aynı kaymayı yapar**,
 *    ama arka plan (titreme + cisim) her seferinde farklıdır (ezber bozucu).
 */
export function makeDistractedPair(
  baseImg: Float64Array,
  dx: number,
  dy: number,
  rng: () => number,
  opts: DistractOpts = {},
): ScreenPair {
  const flicker = opts.flicker ?? 0.12;
  const size = Math.max(1, opts.objectSize ?? 5);
  const amp = opts.objectAmp ?? 0.45;
  const f = new Float64Array(IMG_DIM);
  for (let i = 0; i < IMG_DIM; i++) f[i] = clampPx(baseImg[i] + (rng() * 2 - 1) * flicker);
  // gezgin cisim: rastgele konum + rastgele parlak/koyu kanal değerleri
  const ox = Math.floor(rng() * (IMG_SIZE - size + 1));
  const oy = Math.floor(rng() * (IMG_SIZE - size + 1));
  const col = [0, 1, 2].map(() => (rng() < 0.5 ? -amp : amp));
  for (let y = oy; y < oy + size; y++) {
    for (let x = ox; x < ox + size; x++) {
      const o = (y * IMG_SIZE + x) * 3;
      f[o] = clampPx(f[o] + col[0]);
      f[o + 1] = clampPx(f[o + 1] + col[1]);
      f[o + 2] = clampPx(f[o + 2] + col[2]);
    }
  }
  return { x: f, xn: shiftImage(f, dx, dy), a: Float64Array.from([dx, dy]), dx, dy };
}

/** Verilen görüntü indekslerinden dikkat dağıtıcılı çiftler üretir (aynı tohum → aynı küme). */
export function buildDistractedPairs(
  r: RawImages,
  indices: number[],
  opts: { perImage?: number; maxShift?: number; seed?: number; flicker?: number; objectSize?: number } = {},
): ScreenPair[] {
  const per = opts.perImage ?? 2;
  const ms = opts.maxShift ?? 2;
  const rng = makeRng(opts.seed ?? 123);
  const acts: [number, number][] = [];
  for (let dy = -ms; dy <= ms; dy++) for (let dx = -ms; dx <= ms; dx++) if (dx !== 0 || dy !== 0) acts.push([dx, dy]);
  const pairs: ScreenPair[] = [];
  for (const i of indices) {
    const base = toInput(r, i);
    const start = Math.floor(rng() * acts.length);
    for (let k = 0; k < per; k++) {
      const [dx, dy] = acts[(start + k * 3) % acts.length];
      pairs.push(makeDistractedPair(base, dx, dy, rng, { flicker: opts.flicker, objectSize: opts.objectSize }));
    }
  }
  return pairs;
}