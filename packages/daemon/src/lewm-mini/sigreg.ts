/**
 * SIGReg — Sketched Isotropic Gaussian Regularizer (Epps–Pulley istatistiği).
 * LeWM `module.py::SIGReg` formülünün birebir mini uygulaması (LeWM: knots=17, num_proj=1024;
 * mini sürümde CPU için varsayılan num_proj=256):
 *
 *   t_k = linspace(0, 3, K)            (K = knots)
 *   dt = 3/(K-1); ağırlık = 2*dt (uçlar dt); pencere = exp(-t²/2); w_k = ağırlık · pencere
 *   A: (D × P) rastgele, sütunlar L2-normalize
 *   x_{n,k} = (z_n · a_k) · t_k
 *   err_k = (mean_n cos(x_{n,k}) − phi_k)² + (mean_n sin(x_{n,k}))²
 *   statistic = (Σ_k w_k · err_k) · N
 *   loss = mean_j statistic_j
 *
 * Gradyan wrt z_n analitik (aşağıda `forwardBackward`).
 */
import { makeRng, randn, type Rng } from "./nn";

export class SIGReg {
  readonly t: Float64Array;
  readonly phi: Float64Array;
  readonly weights: Float64Array;

  constructor(
    public readonly knots = 17,
    public readonly numProj = 256,
    private rng: Rng = makeRng(1234),
  ) {
    this.t = new Float64Array(knots);
    this.phi = new Float64Array(knots);
    this.weights = new Float64Array(knots);
    const dt = 3 / (knots - 1);
    for (let k = 0; k < knots; k++) {
      const tk = (3 * k) / (knots - 1);
      const win = Math.exp((-tk * tk) / 2);
      this.t[k] = tk;
      this.phi[k] = win;
      this.weights[k] = (k === 0 || k === knots - 1 ? dt : 2 * dt) * win;
    }
  }

  /**
   * emb: N×D (satır = örnek). Döndürür: loss ve grad (N×D, satır düzeni).
   * `Aprov` verilirse rastgele projeksiyonlar yerine o kullanılır (gradyan testi için deterministik A).
   */
  forwardBackward(emb: Float64Array, n: number, d: number, Aprov?: Float64Array): { loss: number; grad: Float64Array } {
    const P = this.numProj;
    const K = this.knots;

    // A: D×P, sütunlar L2 normalize (LeWM: A.div_(A.norm(p=2, dim=0)))
    let A: Float64Array;
    if (Aprov) {
      if (Aprov.length !== d * P) throw new Error(`Aprov boyu yanlış: ${Aprov.length} ≠ ${d * P}`);
      A = Aprov;
    } else {
      A = new Float64Array(d * P);
      for (let j = 0; j < P; j++) {
        let norm = 0;
        for (let i = 0; i < d; i++) {
          const v = randn(this.rng);
          A[i * P + j] = v;
          norm += v * v;
        }
        norm = Math.sqrt(norm) || 1;
        for (let i = 0; i < d; i++) A[i * P + j] /= norm;
      }
    }

    // u: N×P = emb @ A
    const u = new Float64Array(n * P);
    for (let s = 0; s < n; s++) {
      const eo = s * d;
      for (let j = 0; j < P; j++) {
        let acc = 0;
        for (let i = 0; i < d; i++) acc += emb[eo + i] * A[i * P + j];
        u[s * P + j] = acc;
      }
    }

    // cos/sin ortalamaları: P×K
    const cbar = new Float64Array(P * K);
    const sbar = new Float64Array(P * K);
    for (let j = 0; j < P; j++) {
      for (let s = 0; s < n; s++) {
        const v = u[s * P + j];
        for (let k = 0; k < K; k++) {
          const x = v * this.t[k];
          cbar[j * K + k] += Math.cos(x) / n;
          sbar[j * K + k] += Math.sin(x) / n;
        }
      }
    }

    // loss = (N/P) * Σ_j Σ_k w_k [ (cbar−phi)^2 + sbar^2 ]
    let total = 0;
    for (let j = 0; j < P; j++) {
      for (let k = 0; k < K; k++) {
        const e = cbar[j * K + k] - this.phi[k];
        total += this.weights[k] * (e * e + sbar[j * K + k] * sbar[j * K + k]);
      }
    }
    const loss = (n * total) / P;

    // dLoss/du_{s,j} = (2/P) Σ_k w_k t_k [ −(cbar−phi)·sin(x) + sbar·cos(x) ]
    // dLoss/dz_{s,i} = Σ_j du_{s,j} · A_{i,j}
    const grad = new Float64Array(n * d);
    const twoOverP = 2 / P;
    for (let s = 0; s < n; s++) {
      const eo = s * d;
      for (let j = 0; j < P; j++) {
        const v = u[s * P + j];
        let du = 0;
        for (let k = 0; k < K; k++) {
          const x = v * this.t[k];
          const cb = cbar[j * K + k] - this.phi[k];
          const sb = sbar[j * K + k];
          du += this.weights[k] * this.t[k] * (-cb * Math.sin(x) + sb * Math.cos(x));
        }
        du *= twoOverP;
        if (du === 0) continue;
        for (let i = 0; i < d; i++) grad[eo + i] += du * A[i * P + j];
      }
    }

    return { loss, grad };
  }

  lossOnly(emb: Float64Array, n: number, d: number): number {
    return this.forwardBackward(emb, n, d).loss;
  }
}
