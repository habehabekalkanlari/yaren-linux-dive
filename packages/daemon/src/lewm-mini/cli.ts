#!/usr/bin/env bun
/**
 * LeWM-mini CLI — bağımlılıksız, CPU (Bun).
 *
 *   bun packages/daemon/src/lewm-mini/cli.ts screen [--epochs 6] [--batch 16] [--lr 0.002] [--lambda 0.05] [--num-proj 128]
 *   bun packages/daemon/src/lewm-mini/cli.ts tomato [--epochs 6] ...
 *
 * Veri: python3 packages/daemon/src/lewm-mini/fetch-data.py (CIFAR-10 → screen.bin, Fresh/RottenTomato → tomato.bin)
 *   varsayılan dizin: $YAREN_DATA_DIR/lewm  (~/.local/share/yaren-linux-dive/lewm)
 */
import { join } from "node:path";
import { buildScreenPairs, loadRawImages } from "./dataset";
import { planDemo, predictRot, splitIndices, trainScreen, trainTomato } from "./tasks";

const args = process.argv.slice(2);
const cmd = args[0] ?? "screen";
const arg = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
};
const dataDir = arg("data") ?? join(process.env.YAREN_DATA_DIR ?? join(process.env.HOME ?? ".", ".local/share/yaren-linux-dive"), "lewm");
const epochs = Number(arg("epochs") ?? 6);
const batchSize = Number(arg("batch") ?? 16);
const lr = Number(arg("lr") ?? "0.002");
const lam = Number(arg("lambda") ?? "0.05");
const numProj = Number(arg("num-proj") ?? 128);
const f = (x: number, d = 4) => x.toFixed(d);

if (cmd === "screen") {
  const raw = loadRawImages(dataDir, "screen");
  const { train, val } = splitIndices(raw.n, 0.2, 5);
  const trainPairs = buildScreenPairs(raw, { indices: train, perImage: 3, maxShift: 2, seed: 11 });
  const valPairs = buildScreenPairs(raw, { indices: val, perImage: 3, maxShift: 2, seed: 12 });
  console.log(`[lewm-mini] görev 1: ekran → sonraki kare latent | ${raw.n} görüntü (${train.length} eğitim, ${val.length} doğrulama) | ${trainPairs.length} eğitim çifti`);
  console.log(`[lewm-mini] veri: ${dataDir} (${raw.meta.source})`);
  const t0 = Date.now();
  const res = trainScreen(trainPairs, {
    epochs,
    batchSize,
    lr,
    sigregWeight: lam,
    numProj,
    seed: 7,
    valPairs,
    onLog: (l) => {
      if (l.step === 1 || l.step % 5 === 0) {
        console.log(
          `  adım ${String(l.step).padStart(3)} (ep ${l.epoch}) | pred ${f(l.predLoss)} | sigreg ${f(l.sigregLoss)} | toplam ${f(l.loss)} | latentStd ${f(l.latentStd, 3)} | aktif ${l.activeDims}`,
        );
      }
    },
  });
  const first = res.history[0];
  const last = res.history[res.history.length - 1];
  console.log(`[lewm-mini] parametre: ${res.paramCount.toLocaleString("en-US")} (hedef 1–3M, LeWM tam sürüm ~15M)`);
  console.log(`[lewm-mini] eğitim: ${res.history.length} adım, ${((Date.now() - t0) / 1000).toFixed(1)} sn`);
  console.log(`[lewm-mini] eğitim kaybı: ${f(first.loss)} → ${f(last.loss)} (pred ${f(first.predLoss)} → ${f(last.predLoss)})`);
  console.log(`[lewm-mini] doğrulama: pred ${f(res.valPredLoss)}, sigreg ${f(res.valSigregLoss)}, latentStd ${f(res.valLatentStd, 3)}, aktif boyut ${f(res.valActiveDims, 1)}/${res.model.cfg.latent}`);
  const lossDown = last.loss < first.loss;
  const collapsed = res.valLatentStd < 0.15 || res.valActiveDims < res.model.cfg.latent * 0.25;
  console.log(`[lewm-mini] kontrol: loss düştü=${lossDown} | collapse=${collapsed ? "EVET" : "hayır"}`);

  // CEM planlama demosu: bir doğrulama karesinden hedef kareye eylem planla
  if (val.length) {
    const target = { dx: 2, dy: -1 };
    const demo = planDemo(res.model, raw, val[0], target);
    console.log(
      `[lewm-mini] CEM plan: hedef eylem (${target.dx},${target.dy}), planlanan (${demo.planned.x},${demo.planned.y}) | maliyet sıfır-eylem ${f(demo.costZeroAction)} → planlanan ${f(demo.costPlanned)} | CEM ${demo.history.map((h) => f(h)).join(" → ")}`,
    );
  }
  if (collapsed) process.exitCode = 2;
} else if (cmd === "tomato") {
  const raw = loadRawImages(dataDir, "tomato");
  console.log(`[lewm-mini] görev 2: domates "yarın çürür mü?" | ${raw.n} görüntü (FreshTomato/RottenTomato) | veri: ${dataDir}`);
  const t0 = Date.now();
  const res = trainTomato(raw, {
    epochs,
    batchSize,
    lr,
    sigregWeight: lam,
    numProj,
    seed: 7,
    onLog: (l) => {
      if (l.step === 1 || l.step % 5 === 0) {
        console.log(
          `  adım ${String(l.step).padStart(3)} (ep ${l.epoch}) | bce ${f(l.bce)} | sigreg ${f(l.sigregLoss)} | toplam ${f(l.loss)} | latentStd ${f(l.latentStd, 3)} | aktif ${l.activeDims}`,
        );
      }
    },
  });
  const first = res.history[0];
  const last = res.history[res.history.length - 1];
  console.log(`[lewm-mini] parametre: ${res.paramCount.toLocaleString("en-US")}`);
  console.log(`[lewm-mini] eğitim: ${res.history.length} adım, ${((Date.now() - t0) / 1000).toFixed(1)} sn`);
  console.log(`[lewm-mini] bce: ${f(first.bce)} → ${f(last.bce)} | doğrulama doğruluğu ${(res.valAcc * 100).toFixed(1)}% | val bce ${f(res.valBce)} | latentStd ${f(res.valLatentStd, 3)} aktif ${f(res.valActiveDims, 1)}/${res.model.cfg.latent}`);
  for (const idx of [0, 75]) console.log(`[lewm-mini] örnek ${idx}: P(çürür)=${f(predictRot(res.model, res.head, raw, idx), 3)} etiket=${raw.meta.labels?.[idx]}`);
  if (res.valLatentStd < 0.15) process.exitCode = 2;
} else {
  console.error("kullanım: cli.ts screen|tomato [--data DIR] [--epochs N] [--batch N] [--lr L] [--lambda L] [--num-proj N]");
  process.exit(1);
}
