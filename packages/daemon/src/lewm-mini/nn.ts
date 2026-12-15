/**
 * LeWM-mini — bağımlılıksız mini sinir ağı çekirdeği (CPU, TypeScript/Bun).
 * LeWM (lucas-maes/le-wm) mantığının küçük ölçekli, elle türevli uygulaması:
 *   JEPA: encoder + projector (görüntü → latent), action-conditioned predictor + pred_proj,
 *   kayıp: pred MSE + λ·SIGReg (bkz. sigreg.ts), CEM planlama (bkz. cem.ts).
 * Varsayılan yapılandırmada ~1.1M parametre (LeWM tam sürümü ~15M).
 */

export type Rng = () => number;

/** Deterministik PRNG (mulberry32). */
export function makeRng(seed = 42): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randn(rng: Rng): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Tam bağlı katman: y = W x + b; W: [out × in], b: [out]. Giriş önbelleği tutmaz (reentrant). */
export class Linear {
  readonly W: Float64Array;
  readonly b: Float64Array;
  readonly dW: Float64Array;
  readonly db: Float64Array;

  constructor(
    public readonly inDim: number,
    public readonly outDim: number,
    rng: Rng,
    scale?: number,
  ) {
    const s = scale ?? Math.sqrt(2 / (inDim + outDim));
    this.W = new Float64Array(inDim * outDim);
    this.b = new Float64Array(outDim);
    for (let i = 0; i < this.W.length; i++) this.W[i] = randn(rng) * s;
    this.dW = new Float64Array(inDim * outDim);
    this.db = new Float64Array(outDim);
  }

  get paramCount(): number {
    return this.inDim * this.outDim + this.outDim;
  }

  forward(x: Float64Array): Float64Array {
    const { W, b, inDim, outDim } = this;
    const y = new Float64Array(outDim);
    for (let o = 0; o < outDim; o++) {
      let s = b[o];
      const off = o * inDim;
      for (let i = 0; i < inDim; i++) s += W[off + i] * x[i];
      y[o] = s;
    }
    return y;
  }

  /** dy: [out], x: ileri geçişteki giriş. dx döndürür (needDx=false ise null; gradyanlar yine birikir). */
  backward(dy: Float64Array, x: Float64Array, needDx = true): Float64Array | null {
    const dx = needDx ? new Float64Array(this.inDim) : null;
    const { W, dW, db, inDim, outDim } = this;
    for (let o = 0; o < outDim; o++) {
      const g = dy[o];
      if (g === 0) continue;
      db[o] += g;
      const off = o * inDim;
      if (dx) {
        for (let i = 0; i < inDim; i++) {
          dx[i] += W[off + i] * g;
          dW[off + i] += g * x[i];
        }
      } else {
        for (let i = 0; i < inDim; i++) dW[off + i] += g * x[i];
      }
    }
    return dx;
  }

  grads(): { w: Float64Array; g: Float64Array }[] {
    return [
      { w: this.W, g: this.dW },
      { w: this.b, g: this.db },
    ];
  }
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export type SiluCache = { x: Float64Array; s: Float64Array };

/** SiLU: y = x · sigmoid(x). */
export function siluForward(x: Float64Array): { y: Float64Array; cache: SiluCache } {
  const y = new Float64Array(x.length);
  const s = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const si = sigmoid(x[i]);
    s[i] = si;
    y[i] = x[i] * si;
  }
  return { y, cache: { x, s } };
}

export function siluBackward(dy: Float64Array, c: SiluCache): Float64Array {
  const dx = new Float64Array(dy.length);
  for (let i = 0; i < dy.length; i++) {
    const si = c.s[i];
    dx[i] = dy[i] * (si * (1 + c.x[i] * (1 - si)));
  }
  return dx;
}

export type MlpOut = { y: Float64Array; inputs: Float64Array[]; a: SiluCache[] };

/** Çok katmanlı perceptron: gizli katmanlarda SiLU, çıkış doğrusal. dims = [in, h1, ..., out]. */
export class MLP {
  readonly layers: Linear[];
  constructor(dims: number[], rng: Rng, scale?: number) {
    this.layers = [];
    for (let i = 0; i + 1 < dims.length; i++) this.layers.push(new Linear(dims[i], dims[i + 1], rng, scale));
  }
  get paramCount(): number {
    return this.layers.reduce((a, l) => a + l.paramCount, 0);
  }
  forward(x: Float64Array): MlpOut {
    const inputs: Float64Array[] = [];
    const a: SiluCache[] = [];
    let cur = x;
    for (let i = 0; i < this.layers.length; i++) {
      inputs.push(cur);
      const z = this.layers[i].forward(cur);
      if (i < this.layers.length - 1) {
        const act = siluForward(z);
        a.push(act.cache);
        cur = act.y;
      } else cur = z;
    }
    return { y: cur, inputs, a };
  }
  backward(dy: Float64Array, out: MlpOut, needInputGrad = true): Float64Array | null {
    let d = dy;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      if (i < this.layers.length - 1) d = siluBackward(d, out.a[i]);
      const dx = this.layers[i].backward(d, out.inputs[i], needInputGrad || i > 0);
      if (i === 0) return dx;
      d = dx!;
    }
    return null;
  }
  grads(): { w: Float64Array; g: Float64Array }[] {
    return this.layers.flatMap((l) => l.grads());
  }
}

/** Adam — CPU eğitim için sade optimizer. */
export class Adam {
  private m: Float64Array[];
  private v: Float64Array[];
  private t = 0;
  constructor(
    private params: { w: Float64Array; g: Float64Array }[],
    public lr = 1e-3,
    private b1 = 0.9,
    private b2 = 0.999,
    private eps = 1e-8,
  ) {
    this.m = params.map((p) => new Float64Array(p.w.length));
    this.v = params.map((p) => new Float64Array(p.w.length));
  }
  zeroGrad() {
    for (const p of this.params) p.g.fill(0);
  }
  step() {
    this.t++;
    const bc1 = 1 - this.b1 ** this.t;
    const bc2 = 1 - this.b2 ** this.t;
    const { lr, b1, b2, eps } = this;
    for (let k = 0; k < this.params.length; k++) {
      const { w, g } = this.params[k];
      const m = this.m[k];
      const v = this.v[k];
      for (let i = 0; i < w.length; i++) {
        const gi = g[i];
        if (gi === 0) continue;
        m[i] = b1 * m[i] + (1 - b1) * gi;
        v[i] = b2 * v[i] + (1 - b2) * gi * gi;
        w[i] -= (lr * (m[i] / bc1)) / (Math.sqrt(v[i] / bc2) + eps);
      }
    }
  }
}

/** Vektör yardımcıları. */
export const zeros = (n: number) => new Float64Array(n);
export function concat(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Latent çökme (collapse) ölçütü: satırlar arası ortalama standart sapma ve "aktif" boyut sayısı. */
export function meanStd(rows: Float64Array[], dim: number): { meanStd: number; activeDims: number; stds: Float64Array } {
  const n = rows.length;
  const stds = new Float64Array(dim);
  if (n < 2) return { meanStd: 0, activeDims: 0, stds };
  const mu = new Float64Array(dim);
  for (const r of rows) for (let i = 0; i < dim; i++) mu[i] += r[i] / n;
  for (const r of rows) {
    for (let i = 0; i < dim; i++) {
      const d = r[i] - mu[i];
      stds[i] += (d * d) / n;
    }
  }
  let sum = 0;
  let active = 0;
  for (let i = 0; i < dim; i++) {
    stds[i] = Math.sqrt(stds[i]);
    sum += stds[i];
    if (stds[i] > 0.05) active++;
  }
  return { meanStd: sum / dim, activeDims: active, stds };
}
