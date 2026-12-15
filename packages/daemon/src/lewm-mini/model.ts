/**
 * LeWM-mini modeli — LeWM `jepa.py` + `module.py` mimarisinin küçük, bağımlılıksız hali:
 *   encode(x):   enc1 → SiLU → enc2 (latent) → projector MLP   (= z, "emb")
 *   predict(z,a): actionEnc(a) ile birleştir → predictor MLP → pred_proj MLP (= sonraki latent)
 *   kayıp: MSE(pred, hedef_emb) + λ · SIGReg(emb)   (LeWM `lejepa_forward`)
 * Hedef embedding de encoder'dan gelir (LeWM'deki gibi uçtan uca, detach yok).
 */
import { Adam, Linear, MLP, concat, makeRng, meanStd, siluBackward, siluForward, type MlpOut, type SiluCache } from "./nn";
import type { SIGReg } from "./sigreg";

export type LeWMConfig = {
  imageDim?: number;
  hidden?: number;
  latent?: number;
  actionDim?: number;
  actionEmbed?: number;
  predictorHidden?: number;
  projHidden?: number;
  seed?: number;
};

export const DEFAULT_LEWM_CONFIG: Required<LeWMConfig> = {
  imageDim: 32 * 32 * 3, // 3072
  hidden: 288, // encoder gizli
  latent: 96, // embedding boyutu
  actionDim: 2, // ekran kaydırma (dx, dy)
  actionEmbed: 32,
  predictorHidden: 256,
  projHidden: 256,
  seed: 42,
};

export type EncCache = { img: Float64Array; a1: { y: Float64Array; cache: SiluCache }; pj: MlpOut };
type PredCache = { predOut: MlpOut; pj: MlpOut; actOut: MlpOut };

export class LeWM {
  readonly cfg: Required<LeWMConfig>;
  readonly enc1: Linear;
  readonly enc2: Linear;
  readonly projector: MLP;
  readonly actionEnc: MLP;
  readonly predictor: MLP;
  readonly predProj: MLP;

  constructor(cfg: LeWMConfig = {}) {
    this.cfg = { ...DEFAULT_LEWM_CONFIG, ...cfg };
    const c = this.cfg;
    const rng = makeRng(c.seed);
    this.enc1 = new Linear(c.imageDim, c.hidden, rng);
    this.enc2 = new Linear(c.hidden, c.latent, rng);
    this.projector = new MLP([c.latent, c.projHidden, c.latent], rng);
    this.actionEnc = new MLP([c.actionDim, 64, c.actionEmbed], rng);
    this.predictor = new MLP([c.latent + c.actionEmbed, c.predictorHidden, c.predictorHidden, c.latent], rng);
    this.predProj = new MLP([c.latent, c.projHidden, c.latent], rng);
  }

  get paramCount(): number {
    return (
      this.enc1.paramCount +
      this.enc2.paramCount +
      this.projector.paramCount +
      this.actionEnc.paramCount +
      this.predictor.paramCount +
      this.predProj.paramCount
    );
  }

  grads(): { w: Float64Array; g: Float64Array }[] {
    return [
      ...this.enc1.grads(),
      ...this.enc2.grads(),
      ...this.projector.grads(),
      ...this.actionEnc.grads(),
      ...this.predictor.grads(),
      ...this.predProj.grads(),
    ];
  }

  optimizer(lr = 1e-3): Adam {
    return new Adam(this.grads(), lr);
  }

  /* ------------------------------ forward ------------------------------ */

  encode(img: Float64Array): { z: Float64Array; cache: EncCache } {
    const h1 = this.enc1.forward(img);
    const a1 = siluForward(h1);
    const z0 = this.enc2.forward(a1.y);
    const pj = this.projector.forward(z0);
    return { z: pj.y, cache: { img, a1: { y: a1.y, cache: a1.cache }, pj } };
  }

  predictWithCache(z: Float64Array, action: Float64Array): { zp: Float64Array; cache: PredCache } {
    const actOut = this.actionEnc.forward(action);
    const input = concat(z, actOut.y);
    const predOut = this.predictor.forward(input);
    const pj = this.predProj.forward(predOut.y);
    return { zp: pj.y, cache: { predOut, pj, actOut } };
  }

  /** Çıkarım: z'den sonraki latent. */
  predict(z: Float64Array, action: Float64Array): Float64Array {
    return this.predictWithCache(z, action).zp;
  }

  /* ------------------------------ backward ------------------------------ */

  private backwardEncode(dz: Float64Array, c: EncCache): void {
    const dz0 = this.projector.backward(dz, c.pj, true)!;
    const da1 = this.enc2.backward(dz0, c.a1.y, true)!;
    const dh1 = siluBackward(da1, c.a1.cache);
    this.enc1.backward(dh1, c.img, false); // görüntü girişine gradyan gerekmez
  }

  /** pred yolu: d(z_pred) → z_ctx gradyanı (action_encoder gradyanları da birikir). */
  private backwardPredict(dzp: Float64Array, c: PredCache): Float64Array {
    const dPredY = this.predProj.backward(dzp, c.pj, true)!;
    const dInput = this.predictor.backward(dPredY, c.predOut, true)!;
    const dAct = dInput.subarray(this.cfg.latent);
    this.actionEnc.backward(dAct, c.actOut, false);
    return dInput.slice(0, this.cfg.latent);
  }

  /**
   * Dış bir başlıktan (ör. domates "çürür mü" sınıflandırıcı) latente gelen gradyanı encoder'a yayar.
   * `encode()` çıktısındaki `cache` ile çağrılır.
   */
  backwardFromLatent(dz: Float64Array, cache: EncCache): void {
    this.backwardEncode(dz, cache);
  }

  /* ------------------------------ JEPA adımı ------------------------------ */

  /**
   * Batch üzerinde ileri + (backward=true ise) geri yayılım.
   * x/xn: B×imageDim (ctx ve sonraki kare), a: B×actionDim. Gradyanlar modül içi dW/db'lere BİRİKTİRİLİR
   * (çağıran optimizer.zeroGrad() yapmalı).
   */
  jepaStep(
    batch: { x: Float64Array; xn: Float64Array; a: Float64Array },
    B: number,
    opts: { sigreg: SIGReg; sigregWeight: number; backward: boolean },
  ): { predLoss: number; sigregLoss: number; loss: number; latentStd: number; activeDims: number } {
    const { imageDim, latent: D, actionDim } = this.cfg;
    const encCtx: EncCache[] = [];
    const encTgt: EncCache[] = [];
    const predCaches: PredCache[] = [];
    const zCtx: Float64Array[] = [];
    const zTgt: Float64Array[] = [];
    const zPred: Float64Array[] = [];

    for (let b = 0; b < B; b++) {
      const img = batch.x.subarray(b * imageDim, (b + 1) * imageDim);
      const nxt = batch.xn.subarray(b * imageDim, (b + 1) * imageDim);
      const act = batch.a.subarray(b * actionDim, (b + 1) * actionDim);
      const c = this.encode(img);
      const t = this.encode(nxt);
      const p = this.predictWithCache(c.z, act);
      encCtx.push(c.cache);
      encTgt.push(t.cache);
      predCaches.push(p.cache);
      zCtx.push(c.z);
      zTgt.push(t.z);
      zPred.push(p.zp);
    }

    // MSE(pred, target) — LeWM: (pred_emb − tgt_emb).pow(2).mean()
    const dzPred: Float64Array[] = [];
    const dzTgt: Float64Array[] = [];
    let predSum = 0;
    for (let b = 0; b < B; b++) {
      const p = zPred[b];
      const t = zTgt[b];
      const dp = new Float64Array(D);
      const dt = new Float64Array(D);
      for (let i = 0; i < D; i++) {
        const diff = p[i] - t[i];
        predSum += diff * diff;
        dp[i] = (2 * diff) / (D * B);
        dt[i] = (-2 * diff) / (D * B);
      }
      dzPred.push(dp);
      dzTgt.push(dt);
    }
    const predLoss = predSum / (B * D);

    // SIGReg tüm embeddingler üzerinde (ctx + tgt satırları)
    const emb = new Float64Array(2 * B * D);
    for (let b = 0; b < B; b++) {
      emb.set(zCtx[b], b * D);
      emb.set(zTgt[b], (B + b) * D);
    }
    const sr = opts.sigreg.forwardBackward(emb, 2 * B, D);
    const stats = meanStd([...zCtx, ...zTgt], D);

    if (opts.backward) {
      const lam = opts.sigregWeight;
      for (let b = 0; b < B; b++) {
        // ctx: pred yolu gradyanı + λ·SIGReg gradyanı
        const dzc = this.backwardPredict(dzPred[b], predCaches[b]);
        for (let i = 0; i < D; i++) dzc[i] += lam * sr.grad[b * D + i];
        this.backwardEncode(dzc, encCtx[b]);
        // tgt: MSE gradyanı + λ·SIGReg gradyanı
        const dzt = dzTgt[b];
        for (let i = 0; i < D; i++) dzt[i] += lam * sr.grad[(B + b) * D + i];
        this.backwardEncode(dzt, encTgt[b]);
      }
    }

    return {
      predLoss,
      sigregLoss: sr.loss,
      loss: predLoss + opts.sigregWeight * sr.loss,
      latentStd: stats.meanStd,
      activeDims: stats.activeDims,
    };
  }
}
