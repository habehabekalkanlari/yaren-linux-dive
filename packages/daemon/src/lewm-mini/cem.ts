/**
 * CEM (Cross-Entropy Method) planlama — LeWM `eval.py` CEMSolver + `jepa.py::get_cost/criterion` mantığı:
 *   - Aday eylem dizileri (H × actionDim) Gauss dağılımından örneklenir.
 *   - Her aday predictor ile rollerout edilir (başlangıç latenti → H adım → son latent).
 *   - Maliyet = son latentin hedef latente kareli hatası (LeWM: MSE(pred_emb[...,-1,:], goal_emb[...,-1,:]).sum()).
 *   - En iyi `topk` elit ortalaması/standart sapması yeni dağılımı belirler; `nSteps` sonunda en iyi dizi döner.
 * LeWM ölçek değerleri (config/eval/solver/cem.yaml): num_samples=300, n_steps=30, topk=30, var_scale=1.0.
 * Mini sürümde CPU için daha küçük varsayılanlar kullanılır (çağıran büyütebilir).
 */
import { makeRng, randn } from "./nn";

export type Planner = {
  latent: number;
  actionDim: number;
  predict(z: Float64Array, a: Float64Array): Float64Array;
};

export type CemConfig = {
  horizon?: number; // plan ufku H (adım)
  numSamples?: number; // aday sayısı
  nSteps?: number; // CEM iterasyonu
  topk?: number; // elit sayısı
  varScale?: number; // başlangıç std ölçeği (LeWM: 1.0)
  seed?: number;
};

export type CemResult = {
  actions: Float64Array[]; // H × actionDim (en iyi aday)
  cost: number;
  history: number[]; // her iterasyonun en iyi maliyeti
};

/** Tek bir aday dizinin son latent maliyeti: Σ_d (z_end[d] − goal[d])². */
export function rolloutCost(planner: Planner, start: Float64Array, actions: Float64Array[], goal: Float64Array): number {
  let z: Float64Array = start.slice();
  for (const a of actions) z = planner.predict(z, a);
  let c = 0;
  for (let i = 0; i < goal.length; i++) {
    const d = z[i] - goal[i];
    c += d * d;
  }
  return c;
}

export function cemPlan(
  planner: Planner,
  opts: { start: Float64Array; goal: Float64Array } & CemConfig,
): CemResult {
  const H = Math.max(1, opts.horizon ?? 1);
  const A = planner.actionDim;
  const S = Math.max(2, opts.numSamples ?? 96);
  const K = Math.max(1, Math.min(S, opts.topk ?? Math.max(8, Math.floor(S / 8))));
  const N = Math.max(1, opts.nSteps ?? 8);
  const varScale = opts.varScale ?? 1.0;
  const rng = makeRng(opts.seed ?? 7);

  const mean: Float64Array[] = Array.from({ length: H }, () => new Float64Array(A));
  const std: Float64Array[] = Array.from({ length: H }, () => new Float64Array(A).fill(varScale));
  let best: CemResult = { actions: mean.map((m) => m.slice()), cost: Infinity, history: [] };

  for (let step = 0; step < N; step++) {
    const samples: { cost: number; seq: Float64Array[] }[] = [];
    for (let s = 0; s < S; s++) {
      const seq: Float64Array[] = [];
      for (let t = 0; t < H; t++) {
        const a = new Float64Array(A);
        for (let i = 0; i < A; i++) a[i] = mean[t][i] + std[t][i] * randn(rng);
        seq.push(a);
      }
      samples.push({ cost: rolloutCost(planner, opts.start, seq, opts.goal), seq });
    }
    samples.sort((a, b) => a.cost - b.cost);
    best.history.push(samples[0].cost);
    if (samples[0].cost < best.cost) best = { actions: samples[0].seq.map((a) => a.slice()), cost: samples[0].cost, history: best.history };

    // elit ortalaması / std → yeni dağılım
    const elites = samples.slice(0, K);
    for (let t = 0; t < H; t++) {
      for (let i = 0; i < A; i++) {
        let mu = 0;
        for (const e of elites) mu += e.seq[t][i] / K;
        let va = 0;
        for (const e of elites) {
          const d = e.seq[t][i] - mu;
          va += (d * d) / K;
        }
        mean[t][i] = mu;
        std[t][i] = Math.max(Math.sqrt(va), 1e-3); // sıfır varyansa düşmeyi engelle
      }
    }
  }
  best.history = best.history.slice(-N);
  return best;
}
