/**
 * LeWM-mini görev eğiticileri.
 *
 * Görev 1 — Yaren ekranından sonraki kareyi tahmin (giriş: ekran görüntüsü 32×32 RGB, çıkış: sonraki latent):
 *   veri: hazır CIFAR-10 görüntüleri (100 kare) + "ekran kaydırma" eylemi (dx,dy) → sonraki kare = kaydırılmış kare.
 *   eğitim: LeWM kaybı = pred MSE + λ·SIGReg (bkz. model.ts / sigreg.ts).
 *
 * Görev 2 — Domates "yarın çürür mü?": hazır FreshTomato / RottenTomato veri seti (32×32 RGB).
 *   encoder + doğrusal başlık + SIGReg ile BCE eğitimi; çıktı: çürüme olasılığı.
 */
import { cemPlan, rolloutCost, type CemResult, type Planner } from "./cem";
import { buildDistractedPairs, IMG_DIM, shiftImage, toInput, packBatch, type RawImages, type ScreenPair } from "./dataset";
import { LeWM, type LeWMConfig } from "./model";
import { Linear, makeRng } from "./nn";
import { SIGReg } from "./sigreg";

export type StepLog = {
  step: number;
  epoch: number;
  predLoss: number;
  sigregLoss: number;
  loss: number;
  latentStd: number;
  activeDims: number;
};

/** Dizinleri deterministik karıştırıp train/val olarak ayır. */
export function splitIndices(n: number, valFrac: number, seed = 1): { train: number[]; val: number[] } {
  const rng = makeRng(seed);
  const idx = Array.from({ length: n }, (_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  const nVal = Math.max(1, Math.round(n * valFrac));
  return { train: idx.slice(nVal), val: idx.slice(0, nVal) };
}

export type TrainOpts = {
  epochs?: number;
  batchSize?: number;
  lr?: number;
  sigregWeight?: number;
  numProj?: number;
  seed?: number;
  model?: LeWMConfig;
  onLog?: (l: StepLog) => void;
  /** Görev 1: doğrulama çiftleri (verilmezse eğitim çiftleri değerlendirilir). */
  valPairs?: ScreenPair[];
  /** Hazır model örneği (ör. `--load` ile ağırlık yüklenmiş model); verilmezse `new LeWM(opts.model)`. */
  modelObj?: LeWM;
};

export type ScreenTrainResult = {
  model: LeWM;
  history: StepLog[];
  valPredLoss: number;
  valSigregLoss: number;
  valLatentStd: number;
  valActiveDims: number;
  paramCount: number;
};

/** Görev 1 eğitimi: ekran kare çiftleri (x, a → xn) üzerinde JEPA kaybı. */
export function trainScreen(pairs: ScreenPair[], opts: TrainOpts = {}): ScreenTrainResult {
  const epochs = opts.epochs ?? 6;
  const batchSize = opts.batchSize ?? 16;
  const lr = opts.lr ?? 2e-3;
  const lam = opts.sigregWeight ?? 0.05;
  const rng = makeRng(opts.seed ?? 7);
  const model = opts.modelObj ?? new LeWM(opts.model);
  const sigreg = new SIGReg(17, opts.numProj ?? 128, makeRng(99));
  const adam = model.optimizer(lr);
  const history: StepLog[] = [];
  const order = Array.from({ length: pairs.length }, (_, i) => i);
  let step = 0;

  for (let ep = 0; ep < epochs; ep++) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let start = 0; start + batchSize <= order.length; start += batchSize) {
      const ids = order.slice(start, start + batchSize);
      const batch = packBatch(pairs, ids);
      adam.zeroGrad();
      const res = model.jepaStep(batch, batch.B, { sigreg, sigregWeight: lam, backward: true });
      adam.step();
      step++;
      const log: StepLog = { step, epoch: ep + 1, ...res };
      history.push(log);
      opts.onLog?.(log);
    }
  }

  // Değerlendirme (gradyansız): aynı kayıplar + çökme (collapse) göstergesi
  const ev = evaluateScreen(model, opts.valPairs ?? pairs, { batchSize, sigregWeight: lam, numProj: opts.numProj ?? 128 });
  return {
    model,
    history,
    valPredLoss: ev.predLoss,
    valSigregLoss: ev.sigregLoss,
    valLatentStd: ev.latentStd,
    valActiveDims: ev.activeDims,
    paramCount: model.paramCount,
  };
}

/** Eğitilmiş modelde kayıp + latent çeşitliliği (collapse kontrolü). */
export function evaluateScreen(
  model: LeWM,
  pairs: ScreenPair[],
  opts: { batchSize?: number; sigregWeight?: number; numProj?: number } = {},
): { predLoss: number; sigregLoss: number; latentStd: number; activeDims: number } {
  const batchSize = opts.batchSize ?? 16;
  const lam = opts.sigregWeight ?? 0.05;
  const sigreg = new SIGReg(17, opts.numProj ?? 128, makeRng(999));
  let pred = 0;
  let sig = 0;
  let batches = 0;
  let std = 0;
  let active = 0;
  for (let start = 0; start < pairs.length; start += batchSize) {
    const ids = Array.from({ length: Math.min(batchSize, pairs.length - start) }, (_, k) => start + k);
    const batch = packBatch(pairs, ids);
    const r = model.jepaStep(batch, batch.B, { sigreg, sigregWeight: lam, backward: false });
    pred += r.predLoss;
    sig += r.sigregLoss;
    std += r.latentStd;
    active += r.activeDims;
    batches++;
  }
  return {
    predLoss: pred / Math.max(1, batches),
    sigregLoss: sig / Math.max(1, batches),
    latentStd: std / Math.max(1, batches),
    activeDims: active / Math.max(1, batches),
  };
}

export type PlanDemo = {
  target: { dx: number; dy: number };
  planned: { x: number; y: number };
  costZeroAction: number;
  costPlanned: number;
  history: number[];
};

/**
 * CEM planlama demosu: bir ekran karesinden, verilen kaydırma eylemiyle elde edilen "hedef kare" latenti hedeflenir.
 * Planlayıcı yalnız model.predict kullanır; hedef latent encode(hedef kare)'den gelir.
 */
export function planDemo(model: LeWM, raw: RawImages, imageIndex: number, target: { dx: number; dy: number }, seed = 3): PlanDemo {
  const img = toInput(raw, imageIndex);
  const z0 = model.encode(img).z;
  const goal = model.encode(shiftImage(img, target.dx, target.dy)).z;
  const planner: Planner = { latent: model.cfg.latent, actionDim: 2, predict: (z, a) => model.predict(z, a) };
  const res: CemResult = cemPlan(planner, {
    start: z0,
    goal,
    horizon: 1,
    numSamples: 96,
    nSteps: 8,
    topk: 12,
    varScale: 2.0,
    seed,
  });
  const zeroCost = rolloutCost(planner, z0, [Float64Array.from([0, 0])], goal);
  return {
    target,
    planned: { x: Math.round(res.actions[0][0]), y: Math.round(res.actions[0][1]) },
    costZeroAction: zeroCost,
    costPlanned: res.cost,
    history: res.history,
  };
}

/* ------------------------------ Görev 2: domates "yarın çürür mü?" ------------------------------ */

import { Adam, meanStd } from "./nn";
import type { EncCache } from "./model";

const sigmoidP = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

export type TomatoStepLog = {
  step: number;
  epoch: number;
  bce: number;
  sigregLoss: number;
  loss: number;
  latentStd: number;
  activeDims: number;
};

export type TomatoTrainResult = {
  model: LeWM;
  head: Linear;
  history: TomatoStepLog[];
  valAcc: number;
  valBce: number;
  valLatentStd: number;
  valActiveDims: number;
  paramCount: number; // encoder (+yardımcılar) + sınıflandırma başlığı
};

export type TomatoOpts = Omit<TrainOpts, "onLog" | "valPairs"> & {
  valFrac?: number;
  onLog?: (l: TomatoStepLog) => void;
  /** Hazır sınıflandırma başlığı (ör. `--load` ile yüklenmiş); verilmezse sıfırdan üretilir. */
  headObj?: Linear;
};

/** Domates görüntüsünden "çürür mü" (rotten) olasılığı (0..1). */
export function predictRot(model: LeWM, head: Linear, raw: RawImages, index: number): number {
  const z = model.encode(toInput(raw, index)).z;
  return sigmoidP(head.forward(z)[0]);
}

/**
 * Görev 2 eğitimi: encoder + doğrusal başlık. Kayıp = BCE(çürük=1) + λ·SIGReg (çökme engeli).
 * Etiket: 0 = taze (FreshTomato), 1 = çürük (RottenTomato) — "yarın çürür mü?" sorusunun proxy'si.
 */
export function trainTomato(raw: RawImages, opts: TomatoOpts = {}): TomatoTrainResult {
  const labels = raw.meta.labels ?? [];
  if (labels.length !== raw.n) throw new Error("tomato: etiketler eksik (labels)");
  const epochs = opts.epochs ?? 6;
  const batchSize = opts.batchSize ?? 16;
  const lr = opts.lr ?? 2e-3;
  const lam = opts.sigregWeight ?? 0.05;
  const rng = makeRng(opts.seed ?? 7);
  const model = opts.modelObj ?? new LeWM(opts.model);
  const head = opts.headObj ?? new Linear(model.cfg.latent, 1, makeRng((opts.seed ?? 7) + 1));
  const sigreg = new SIGReg(17, opts.numProj ?? 128, makeRng(99));
  const adam = new Adam([...model.grads(), ...head.grads()], lr);

  // sınıf dengeli train/val bölmesi
  const fresh = Array.from({ length: raw.n }, (_, i) => i).filter((i) => labels[i] === 0);
  const rotten = Array.from({ length: raw.n }, (_, i) => i).filter((i) => labels[i] === 1);
  const vf = opts.valFrac ?? 0.2;
  const sf = splitIndices(fresh.length, vf, 11);
  const sr = splitIndices(rotten.length, vf, 12);
  const trainIdx = [...sf.train.map((i) => fresh[i]), ...sr.train.map((i) => rotten[i])];
  const valIdx = [...sf.val.map((i) => fresh[i]), ...sr.val.map((i) => rotten[i])];

  const history: TomatoStepLog[] = [];
  const order = trainIdx.slice();
  let step = 0;
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let start = 0; start + batchSize <= order.length; start += batchSize) {
      const ids = order.slice(start, start + batchSize);
      const B = ids.length;
      const D = model.cfg.latent;
      const zs: Float64Array[] = [];
      const caches: EncCache[] = [];
      const dlogits = new Float64Array(B);
      let bce = 0;
      for (let b = 0; b < B; b++) {
        const id = ids[b];
        const e = model.encode(toInput(raw, id));
        zs.push(e.z);
        caches.push(e.cache);
        const logit = head.forward(e.z)[0];
        const y = labels[id];
        bce += Math.max(logit, 0) - logit * y + Math.log1p(Math.exp(-Math.abs(logit))); // kararlı BCE
        dlogits[b] = (sigmoidP(logit) - y) / B;
      }
      bce /= B;
      const emb = new Float64Array(B * D);
      for (let b = 0; b < B; b++) emb.set(zs[b], b * D);
      const srRes = sigreg.forwardBackward(emb, B, D);
      const stats = meanStd(zs, D);

      adam.zeroGrad();
      for (let b = 0; b < B; b++) {
        const dz = head.backward(Float64Array.from([dlogits[b]]), zs[b], true)!;
        for (let i = 0; i < D; i++) dz[i] += lam * srRes.grad[b * D + i];
        model.backwardFromLatent(dz, caches[b]);
      }
      adam.step();
      step++;
      const log: TomatoStepLog = {
        step,
        epoch: ep + 1,
        bce,
        sigregLoss: srRes.loss,
        loss: bce + lam * srRes.loss,
        latentStd: stats.meanStd,
        activeDims: stats.activeDims,
      };
      history.push(log);
      opts.onLog?.(log);
    }
  }

  // val değerlendirmesi
  let correct = 0;
  let bceSum = 0;
  const valZ: Float64Array[] = [];
  for (const id of valIdx) {
    const e = model.encode(toInput(raw, id));
    valZ.push(e.z);
    const logit = head.forward(e.z)[0];
    const p = sigmoidP(logit);
    const y = labels[id];
    if ((p >= 0.5 ? 1 : 0) === y) correct++;
    bceSum += Math.max(logit, 0) - logit * y + Math.log1p(Math.exp(-Math.abs(logit)));
  }
  const vstats = meanStd(valZ, model.cfg.latent);
  return {
    model,
    head,
    history,
    valAcc: correct / Math.max(1, valIdx.length),
    valBce: bceSum / Math.max(1, valIdx.length),
    valLatentStd: vstats.meanStd,
    valActiveDims: vstats.activeDims,
    paramCount: model.paramCount + head.paramCount,
  };
}

/* ------------------------------ ADIM 3: dikkat dağıtıcılı eğitim + CEM kararı ------------------------------ */

export type DistractedTrainOpts = TrainOpts & {
  valFrac?: number;
  flicker?: number; // titreme genliği (varsayılan 0.12)
  maxShift?: number; // eylem aralığı (varsayılan 2 → [-2..2]²)
  pairsPerImage?: number; // görüntü başına çift (varsayılan 2)
  objectSize?: number; // gezgin cisim boyu (varsayılan 5)
};

export type DistractedTrainResult = ScreenTrainResult & { valPairs: ScreenPair[] };

/**
 * Görev 1 — DİKKAT DAĞITICILI varyant: her epoch eğitim çiftleri YENİDEN üretilir.
 * Aynı CIFAR karesi + aynı (dx,dy) için titreme ve gezgin cisim her seferinde farklıdır → piksel ezberi bozulur;
 * yalnızca "eylem → kayma" ilişkisi öğrenilebilir. Doğrulama kümesi sabit tohumludur (dürüst kıyas).
 */
export function trainScreenDistracted(raw: RawImages, opts: DistractedTrainOpts = {}): DistractedTrainResult {
  const epochs = opts.epochs ?? 6;
  const batchSize = opts.batchSize ?? 16;
  const lr = opts.lr ?? 2e-3;
  const lam = opts.sigregWeight ?? 0.05;
  const flicker = opts.flicker ?? 0.12;
  const maxShift = opts.maxShift ?? 2;
  const perImage = opts.pairsPerImage ?? 2;
  const objectSize = opts.objectSize;
  const seed = opts.seed ?? 7;
  const { train, val } = splitIndices(raw.n, opts.valFrac ?? 0.2, 5);
  const model = opts.modelObj ?? new LeWM(opts.model);
  const sigreg = new SIGReg(17, opts.numProj ?? 128, makeRng(99));
  const adam = model.optimizer(lr);
  const history: StepLog[] = [];
  let step = 0;
  const shuffleRng = makeRng(seed);

  // Doğrulama çiftleri: sabit tohum (değerlendirme boyunca aynı)
  const valPairs = buildDistractedPairs(raw, val, { perImage, maxShift, flicker, objectSize, seed: 1200 + seed });

  for (let ep = 0; ep < epochs; ep++) {
    // HER EPOCH yeni dikkat dağıtıcı (farklı titreme + farklı gezgin cisim konumu)
    const pairs = buildDistractedPairs(raw, train, { perImage, maxShift, flicker, objectSize, seed: (seed + 1) * 1000 + ep });
    const order = Array.from({ length: pairs.length }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(shuffleRng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let start = 0; start + batchSize <= order.length; start += batchSize) {
      const ids = order.slice(start, start + batchSize);
      const batch = packBatch(pairs, ids);
      adam.zeroGrad();
      const res = model.jepaStep(batch, batch.B, { sigreg, sigregWeight: lam, backward: true });
      adam.step();
      step++;
      const log: StepLog = { step, epoch: ep + 1, ...res };
      history.push(log);
      opts.onLog?.(log);
    }
  }

  const ev = evaluateScreen(model, opts.valPairs ?? valPairs, { batchSize, sigregWeight: lam, numProj: opts.numProj ?? 128 });
  return {
    model,
    history,
    valPredLoss: ev.predLoss,
    valSigregLoss: ev.sigregLoss,
    valLatentStd: ev.latentStd,
    valActiveDims: ev.activeDims,
    paramCount: model.paramCount,
    valPairs,
  };
}

/** Verilen bir (start, next) çifti için CEM planı: başlangıç latenti çiftin x'inden, hedef latenti xn'inden gelir. */
export function planDemoPair(model: LeWM, pair: ScreenPair, seed = 3): PlanDemo {
  const z0 = model.encode(pair.x).z;
  const goal = model.encode(pair.xn).z;
  return cemOnLatents(model, z0, goal, { dx: pair.dx, dy: pair.dy }, seed);
}

function cemOnLatents(
  model: LeWM,
  z0: Float64Array,
  goal: Float64Array,
  target: { dx: number; dy: number },
  seed: number,
): PlanDemo {
  const planner: Planner = { latent: model.cfg.latent, actionDim: 2, predict: (z, a) => model.predict(z, a) };
  const res: CemResult = cemPlan(planner, {
    start: z0,
    goal,
    horizon: 1,
    numSamples: 96,
    nSteps: 8,
    topk: 12,
    varScale: 2.0,
    seed,
  });
  const zeroCost = rolloutCost(planner, z0, [Float64Array.from([0, 0])], goal);
  return {
    target,
    planned: { x: Math.round(res.actions[0][0]), y: Math.round(res.actions[0][1]) },
    costZeroAction: zeroCost,
    costPlanned: res.cost,
    history: res.history,
  };
}

export type CemVerdictText = "gürültüyü yok saydı" | "gürültüyü yok sayamadı, dikkat dağıtıcıya takıldı";

/**
 * Dürüst CEM kararı: "gürültüyü yok saydı" demek için İKİ koşul birlikte gerekir:
 *  (1) planlanan eylem hedefe ±tol (±1) isabet ediyor,
 *  (2) maliyet sıfır-eylem maliyetinden en az %2 düşük.
 * Maliyet düşse bile plan hedefi tutturamıyorsa "yok sayamadı" denir — latent uzayda maliyeti
 * düşüren herhangi bir eylem bulmak planlama başarısı değildir.
 */
export function cemVerdict(demo: PlanDemo, margin = 0.98, tol = 1): CemVerdictText {
  const hit =
    Math.abs(demo.planned.x - demo.target.dx) <= tol && Math.abs(demo.planned.y - demo.target.dy) <= tol;
  const cheaper = demo.costPlanned < demo.costZeroAction * margin;
  return hit && cheaper ? "gürültüyü yok saydı" : "gürültüyü yok sayamadı, dikkat dağıtıcıya takıldı";
}
