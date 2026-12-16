import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cemPlan, type Planner } from "../src/lewm-mini/cem";
import { IMG_DIM, IMG_SIZE, makeDistractedPair, shiftImage, toInput, type RawImages, type ScreenPair } from "../src/lewm-mini/dataset";
import { DEFAULT_LEWM_CONFIG, LeWM } from "../src/lewm-mini/model";
import { Linear, makeRng, randn } from "../src/lewm-mini/nn";
import { SIGReg } from "../src/lewm-mini/sigreg";
import { cemVerdict, evaluateScreen, planDemoPair, predictRot, trainScreen, trainScreenDistracted, trainTomato } from "../src/lewm-mini/tasks";
import { loadWeights, saveWeights } from "../src/lewm-mini/weights";

/** Testlerde hızlı çalışsın diye küçük yapı (üretim varsayılanı 1.14M — ilk testte doğrulanır). */
const SMALL = { hidden: 48, latent: 16, actionEmbed: 8, predictorHidden: 48, projHidden: 32, actionDim: 2 };

function synthFrame(seed: number): Float64Array {
  const img = new Float64Array(IMG_DIM);
  const rng = makeRng(seed);
  for (let i = 0; i < IMG_DIM; i++) img[i] = (rng() - 0.5) * 0.6; // arka plan gürültüsü
  const bx = Math.floor(rng() * 20);
  const by = Math.floor(rng() * 20);
  for (let y = by; y < by + 8; y++) {
    for (let x = bx; x < bx + 8; x++) {
      const o = (y * IMG_SIZE + x) * 3;
      img[o] = 0.9;
      img[o + 1] = 0.3 + rng() * 0.3;
      img[o + 2] = -0.2;
    }
  }
  return img;
}

function synthPairs(n: number): ScreenPair[] {
  const acts = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [2, -1],
    [-2, 1],
    [1, 1],
    [-1, -1],
  ];
  const pairs: ScreenPair[] = [];
  for (let i = 0; i < n; i++) {
    const img = synthFrame(100 + i);
    const [dx, dy] = acts[i % acts.length];
    pairs.push({ x: img, xn: shiftImage(img, dx, dy), a: Float64Array.from([dx, dy]), dx, dy });
  }
  return pairs;
}

describe("LeWM-mini — model & SIGReg", () => {
  test("parametre sayısı 1–2M aralığında (LeWM tam sürüm ~15M'in küçük sürümü)", () => {
    const m = new LeWM(DEFAULT_LEWM_CONFIG);
    expect(m.paramCount).toBeGreaterThan(1_000_000);
    expect(m.paramCount).toBeLessThan(2_000_000);
    const img = new Float64Array(IMG_DIM).fill(0.1);
    const e = m.encode(img);
    expect(e.z.length).toBe(DEFAULT_LEWM_CONFIG.latent);
    const zp = m.predict(e.z, Float64Array.from([1, -1]));
    expect(zp.length).toBe(DEFAULT_LEWM_CONFIG.latent);
    expect(zp.every((v) => Number.isFinite(v))).toBe(true);
  });

  test("SIGReg: Gauss latentte küçük, sabit (collapse) latentte büyük; gradyan sonlu farkla uyumlu", () => {
    const sr = new SIGReg(17, 128, makeRng(5));
    const rng = makeRng(77);
    const N = 96;
    const D = 8;
    const gauss = new Float64Array(N * D);
    for (let i = 0; i < gauss.length; i++) gauss[i] = randn(rng); // standart normal
    const lGauss = sr.lossOnly(gauss, N, D);
    // Epps–Pulley istatistiği N ile ölçeklendiği için Gauss latentte beklenen değer ~O(1) (≈1-2);
    // sabit (collapse) latentte ise N·~1 mertebesinde çok büyük olur.
    expect(lGauss).toBeGreaterThan(0.1);
    expect(lGauss).toBeLessThan(3);

    const collapsed = new Float64Array(N * D); // tüm örnekler aynı vektör → isotropic Gauss değil
    for (let s = 0; s < N; s++) collapsed[s * D] = 1.5;
    const lCol = sr.lossOnly(collapsed, N, D);
    expect(lCol).toBeGreaterThan(1);
    expect(lCol).toBeGreaterThan(lGauss * 5);

    // sonlu fark gradyan kontrolü (küçük konfig, sabit A)
    const sr2 = new SIGReg(5, 6, makeRng(3));
    const n = 4;
    const d = 3;
    const P = 6;
    const A = new Float64Array(d * P);
    for (let j = 0; j < P; j++) {
      let norm = 0;
      for (let i = 0; i < d; i++) {
        const v = randn(rng);
        A[i * P + j] = v;
        norm += v * v;
      }
      norm = Math.sqrt(norm) || 1;
      for (let i = 0; i < d; i++) A[i * P + j] /= norm;
    }
    const x = new Float64Array(n * d);
    for (let i = 0; i < x.length; i++) x[i] = randn(rng) * 0.7;
    const { grad } = sr2.forwardBackward(x, n, d, A);
    const eps = 1e-6;
    for (const idx of [0, 2, 5, 11]) {
      const xp = x.slice();
      xp[idx] += eps;
      const xm = x.slice();
      xm[idx] -= eps;
      const num = (sr2.forwardBackward(xp, n, d, A).loss - sr2.forwardBackward(xm, n, d, A).loss) / (2 * eps);
      expect(Math.abs(num - grad[idx])).toBeLessThan(1e-4);
    }
  });

  test("CEM planlama: doğrusal latent dinamikte hedefe giden eylemi bulur, maliyet düşer", () => {
    // predict(z, a) = z + [a0, 2·a1]
    const planner: Planner = {
      latent: 2,
      actionDim: 2,
      predict: (z, a) => Float64Array.from([z[0] + a[0], z[1] + 2 * a[1]]),
    };
    const start = Float64Array.from([0, 0]);
    const goal = Float64Array.from([1.5, -2]);
    const res = cemPlan(planner, { start, goal, horizon: 1, numSamples: 128, nSteps: 10, topk: 16, varScale: 2, seed: 1 });
    expect(Math.abs(res.actions[0][0] - 1.5)).toBeLessThan(0.15);
    expect(Math.abs(res.actions[0][1] + 1)).toBeLessThan(0.15);
    expect(res.cost).toBeLessThan(0.05);
    expect(res.history[res.history.length - 1]).toBeLessThan(res.history[0]);
  });
});

describe("LeWM-mini — görev 1: ekran → sonraki kare latent (eğitim + collapse kontrolü)", () => {
  test("sentetik 24 çiftte JEPA eğitimi: kayıp düşer, latent çökmez", () => {
    const pairs = synthPairs(24);
    const res = trainScreen(pairs, {
      epochs: 10,
      batchSize: 8,
      lr: 2e-3,
      sigregWeight: 0.05,
      numProj: 32,
      seed: 3,
      model: SMALL,
      valPairs: pairs,
    });
    expect(res.history.length).toBeGreaterThan(10);
    const first = res.history[0];
    const last = res.history[res.history.length - 1];
    // Başlangıçta latentler küçük (0.07) olduğu için pred MSE yapay düşük; asıl ölçü toplam kayıp + SIGReg.
    // Eğitim: toplam kayıp (pred + λ·sigreg) ve SIGReg kaybı düşer; latentStd büyüyüp sağlıklı kalır (collapse yok).
    expect(last.loss).toBeLessThan(first.loss * 0.6);
    expect(last.sigregLoss).toBeLessThan(first.sigregLoss);
    expect(res.valLatentStd).toBeGreaterThan(0.3);
    expect(res.valActiveDims).toBeGreaterThanOrEqual(SMALL.latent);
    expect(res.valPredLoss).toBeGreaterThan(0);
    expect(res.valPredLoss).toBeLessThan(0.05);
  });
});

describe("LeWM-mini — ADIM 2: ağırlık kaydet/yükle (JSON)", () => {
  const flat = (m: LeWM) => m.grads().map((p) => p.w);

  test("10+ adım eğit → kaydet → yeni model → yükle: ağırlıklar birebir aynı, loss kaldığı yerden", () => {
    const pairs = synthPairs(24);
    const LAM = 0.05;
    const opts = { batchSize: 8, lr: 2e-3, sigregWeight: LAM, numProj: 32, seed: 3, model: SMALL, valPairs: pairs };
    // sıfırdan modelin başlangıç TOPLAM kaybı (pred + λ·sigreg) — kıyas için
    const fEv = evaluateScreen(new LeWM(SMALL), pairs, { batchSize: 8, sigregWeight: LAM, numProj: 32 });
    const freshLoss = fEv.predLoss + LAM * fEv.sigregLoss;
    const totalOf = (ev: { predLoss: number; sigregLoss: number }) => ev.predLoss + LAM * ev.sigregLoss;

    const r1 = trainScreen(pairs, { ...opts, epochs: 4 }); // 4 epoch × 3 batch = 12 adım
    expect(r1.history.length).toBeGreaterThanOrEqual(10);

    const dir = mkdtempSync(join(tmpdir(), "yaren-lewm-w-"));
    const wp = join(dir, "weights-screen.json");
    const s = saveWeights(r1.model, wp);
    expect(s.ok).toBe(true);
    expect(s.params).toBe(r1.model.paramCount);
    expect(existsSync(wp)).toBe(true);

    // yeni model → yükle
    const m2 = new LeWM(SMALL);
    const lr = loadWeights(m2, wp);
    expect(lr.ok).toBe(true);
    if (!lr.ok) return;
    expect(lr.params).toBe(s.params);

    // ağırlıklar birebir aynı mı?
    const a = flat(r1.model);
    const b = flat(m2);
    expect(b.length).toBe(a.length);
    let mismatches = 0;
    for (let i = 0; i < a.length; i++) {
      expect(b[i].length).toBe(a[i].length);
      for (let j = 0; j < a[i].length; j++) if (a[i][j] !== b[i][j]) mismatches++;
    }
    expect(mismatches).toBe(0);

    // loss kaldığı yerden: yüklü modelin değerlendirmesi kaydedilenle birebir
    const evA = evaluateScreen(r1.model, pairs, { batchSize: 8, sigregWeight: 0.05, numProj: 32 });
    const evB = evaluateScreen(m2, pairs, { batchSize: 8, sigregWeight: 0.05, numProj: 32 });
    expect(evB.predLoss).toBeCloseTo(evA.predLoss, 10);
    expect(evB.sigregLoss).toBeCloseTo(evA.sigregLoss, 10);
    expect(totalOf(evB)).toBeLessThan(freshLoss); // yüklü model eğitilmiş seviyede

    // devam eğitimi (yüklenen modelle): ilk adım kaybı, kaydedilen son kaybın seviyesinden başlar (sıfırdan değil)
    const lastSaved = r1.history[r1.history.length - 1];
    const r2 = trainScreen(pairs, { ...opts, epochs: 2, modelObj: m2 });
    const firstCont = r2.history[0];
    expect(firstCont.loss).toBeLessThan(lastSaved.loss * 3); // aniden başlangıç kaybına sıçramıyor
    expect(firstCont.loss).toBeGreaterThan(lastSaved.loss * 0.1);
    expect(r2.history.length).toBeGreaterThan(0);
    // devam eden modelin son değerlendirmesi de sıfırdan başlatılmış değil
    expect(totalOf(evaluateScreen(m2, pairs, { batchSize: 8, sigregWeight: LAM, numProj: 32 }))).toBeLessThan(freshLoss);
  });

  test("eksik/bozuk/uyumsuz dosyada loadWeights {ok:false}; model değişmez", () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-lewm-bad-"));
    const m = new LeWM(SMALL);
    const snapshot = flat(m).map((arr) => arr.slice());

    // dosya yok
    const r1 = loadWeights(m, join(dir, "yok.json"));
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toBe("dosya yok");

    // bozuk JSON
    const bad = join(dir, "bozuk.json");
    writeFileSync(bad, "{ bu json değil");
    const r2 = loadWeights(m, bad);
    expect(r2.ok).toBe(false);

    // config uyuşmazlığı: SMALL ağırlığını farklı yapıya yükle
    const good = join(dir, "iyi.json");
    saveWeights(m, good);
    const other = new LeWM({ ...SMALL, latent: 24 });
    const r3 = loadWeights(other, good);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.reason).toContain("config uyuşmuyor");

    // hiçbir başarısız yükleme modeli değiştirmedi
    const after = flat(m);
    for (let i = 0; i < snapshot.length; i++) expect(Array.from(after[i])).toEqual(Array.from(snapshot[i]));
  });
});

describe("LeWM-mini — görev 2: domates 'yarın çürür mü?'", () => {
  function synthTomato(): RawImages {
    const n = 40;
    const data = new Uint8Array(n * IMG_DIM);
    const labels: number[] = [];
    for (let i = 0; i < n; i++) {
      const rotten = i % 2 === 1;
      labels.push(rotten ? 1 : 0);
      for (let p = 0; p < IMG_SIZE * IMG_SIZE; p++) {
        const o = i * IMG_DIM + p * 3;
        if (rotten) {
          data[o] = 70 + (p % 17);
          data[o + 1] = 130;
          data[o + 2] = 40;
        } else {
          data[o] = 220;
          data[o + 1] = 40;
          data[o + 2] = 40;
        }
      }
    }
    return { n, data, meta: { labels, source: "synthetic", kind: "tomato-fresh-rotten" } };
  }

  test("taze/çürük ayrımı öğrenilir, BCE düşer, latent çökmez", () => {
    const raw = synthTomato();
    const res = trainTomato(raw, { epochs: 5, batchSize: 8, lr: 3e-3, sigregWeight: 0.05, numProj: 32, seed: 5, model: SMALL });
    expect(res.history.length).toBeGreaterThan(3);
    expect(res.history[res.history.length - 1].bce).toBeLessThan(res.history[0].bce);
    expect(res.valAcc).toBeGreaterThanOrEqual(0.7);
    expect(res.valBce).toBeLessThan(0.6);
    expect(res.valLatentStd).toBeGreaterThan(0.05);
  });

  test("domates: encoder + head kaydet/yükle → aynı olasılıklar", () => {
    const raw = synthTomato();
    const r = trainTomato(raw, { epochs: 3, batchSize: 8, lr: 3e-3, sigregWeight: 0.05, numProj: 32, seed: 5, model: SMALL });
    const wp = join(mkdtempSync(join(tmpdir(), "yaren-lewm-tw-")), "weights-tomato.json");
    const s = saveWeights(r.model, wp, { head: r.head });
    expect(s.ok).toBe(true);
    const m2 = new LeWM(SMALL);
    const h2 = new Linear(SMALL.latent, 1, makeRng(1));
    const l = loadWeights(m2, wp, { head: h2 });
    expect(l.ok).toBe(true);
    for (const idx of [0, 1, 20, 39]) {
      expect(predictRot(m2, h2, raw, idx)).toBeCloseTo(predictRot(r.model, r.head, raw, idx), 12);
    }
  });
});

/* ------------------------------ ADIM 3: dikkat dağıtıcı ------------------------------ */

function synthScreenRaw(n: number): RawImages {
  const data = new Uint8Array(n * IMG_DIM);
  const rng = makeRng(321);
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < IMG_SIZE * IMG_SIZE; p++) {
      const o = i * IMG_DIM + p * 3;
      const v = Math.floor(60 + rng() * 80);
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
    }
    const bx = Math.floor(rng() * 20);
    const by = Math.floor(rng() * 20);
    for (let y = by; y < by + 8; y++) {
      for (let x = bx; x < bx + 8; x++) {
        const o = i * IMG_DIM + (y * IMG_SIZE + x) * 3;
        data[o] = 220;
        data[o + 1] = Math.floor(80 + rng() * 100);
        data[o + 2] = 60;
      }
    }
  }
  return { n, data, meta: { source: "synthetic-screen" } };
}

describe("LeWM-mini — ADIM 3: dikkat dağıtıcı (titreme + gezgin cisim) ve CEM", () => {
  test("makeDistractedPair: aynı aksiyon aynı kaymayı yapar; arka plan her çağrıda farklı", () => {
    const raw = synthScreenRaw(4);
    const base = toInput(raw, 0);
    const p1 = makeDistractedPair(base, 2, -1, makeRng(1));
    const p2 = makeDistractedPair(base, 2, -1, makeRng(2));
    expect(Array.from(p1.a)).toEqual([2, -1]);
    // xn = x'in (dx,dy) kaydırılmışı (her iki örnekte de aynı kural)
    expect(Array.from(p1.xn)).toEqual(Array.from(shiftImage(p1.x, 2, -1)));
    expect(Array.from(p2.xn)).toEqual(Array.from(shiftImage(p2.x, 2, -1)));
    // arka planlar farklı: titreme + gezgin cisim rastgele → x'ler farklı
    let diff = 0;
    for (let i = 0; i < 600; i++) if (p1.x[i] !== p2.x[i]) diff++;
    expect(diff).toBeGreaterThan(100);
    // temiz kareden de bozulmuş (pixel 0 titreme ile değişir)
    expect(p1.x[0]).not.toBe(base[0]);
  });

  test("distracted 30 adım: loss düşüyor mu, collapse var mı, CEM maliyeti düşüyor mu? (dürüst rapor)", () => {
    const raw = synthScreenRaw(24);
    const res = trainScreenDistracted(raw, {
      epochs: 15,
      batchSize: 8,
      lr: 2e-3,
      sigregWeight: 0.05,
      numProj: 32,
      seed: 3,
      pairsPerImage: 1,
      model: SMALL,
    });
    expect(res.history.length).toBeGreaterThanOrEqual(30);
    const first = res.history[0];
    const last = res.history[res.history.length - 1];
    const collapsed = res.valLatentStd < 0.15 || res.valActiveDims < SMALL.latent * 0.25;
    const pair = res.valPairs[0];
    expect(pair).toBeTruthy();
    const demo = planDemoPair(res.model, pair);
    const verdict = cemVerdict(demo);
    console.log(
      `[ADIM3] adım=${res.history.length} | eğitim loss ${first.loss.toFixed(4)} → ${last.loss.toFixed(4)} | valPred ${res.valPredLoss.toFixed(4)} | latentStd ${res.valLatentStd.toFixed(3)}, aktif ${res.valActiveDims}/${SMALL.latent} (collapse=${collapsed}) | CEM hedef (${pair.dx},${pair.dy}) → plan (${demo.planned.x},${demo.planned.y}) | maliyet sıfır-eylem ${demo.costZeroAction.toFixed(4)} → planlanan ${demo.costPlanned.toFixed(4)} | sonuç: ${verdict}`,
    );
    // Ölçümün yapıldığını ve raporun tutarlı olduğunu doğrular; CEM sonucunu olduğu gibi raporlar (zorla yeşil yok).
    expect(last.loss).toBeLessThan(first.loss);
    expect(collapsed).toBe(false);
    expect(Number.isFinite(demo.costPlanned)).toBe(true);
    expect(verdict === "gürültüyü yok saydı" || verdict === "gürültüyü yok sayamadı, dikkat dağıtıcıya takıldı").toBe(true);
  });
});
