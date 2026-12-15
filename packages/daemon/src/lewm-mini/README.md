# LeWM-mini (Yaren içi deneysel dünya modeli — İSKELET)

> **DURUM (dürüst):** İskelet kuruldu (encoder + predictor + SIGReg + CEM + eğitim döngüsü).
> **Dinamik henüz öğrenilmedi.** ~90–180 adımda kaydırma dinamiği öğrenilmedi; CEM ekran görevinde hedef eylemi
> **bulamıyor**. Aşağıdaki sayılar bunu saklamaz: eğitim döngüsü ve latent düzenleyici çalışıyor, dünya modeli
> henüz öğrenmiş değil.

LeWorldModel ([lucas-maes/le-wm](https://github.com/lucas-maes/le-wm)) mantığının **küçük, bağımlılıksız, CPU**
(TypeScript / Bun) uygulaması. Yaren'in mevcut kodunu etkilemez; `packages/daemon/src/lewm-mini/` altında yaşar.

## LeWM'den alınan mantık

| LeWM (`jepa.py`, `module.py`, `eval.py`) | lewm-mini |
|---|---|
| `encode`: encoder + `projector` MLP → embedding `emb` | `model.ts` → `LeWM.encode` (MLP encoder 3072→288→96 + projector 96→256→96) |
| `predict`: action_encoder + AR predictor + `pred_proj` | `model.ts` → `LeWM.predict` (actionEmb 2→64→32, girdi [z; actEmb] → 256→256→96 → pred_proj) |
| Kayıp: `(pred − tgt)².mean() + λ·SIGReg(emb)` (hedef de encoder'dan, detach yok) | `model.ts::jepaStep` + `sigreg.ts::SIGReg` |
| SIGReg: Epps–Pulley, `knots=17`, `t∈[0,3]`, `num_proj` rastgele L2-normalize projeksiyon, `statistic = (err @ w)·N` | `sigreg.ts` (aynı formül; `num_proj` varsayılan 256/CPU, gradyan analitik) |
| CEM planlama: aday eylem dizileri → rollout → son latent MSE → elit güncelle | `cem.ts::cemPlan` (`horizon`, `numSamples`, `topK`, `nSteps`, `varScale`) |
| ~15M param, GPU, transformers | **~1.14M param** (`DEFAULT_LEWM_CONFIG`), CPU, saf TS (0 bağımlılık) |

## Dosylar

- `nn.ts` — Linear, MLP (SiLU), Adam, RNG, `meanStd` (collapse ölçütü)
- `model.ts` — `LeWM` sınıfı: `encode`, `predict`, `jepaStep` (pred MSE + λ·SIGReg geri yayılımı), `paramCount`
- `sigreg.ts` — SIGReg (Epps–Pulley) öne/geri
- `cem.ts` — CEM planlayıcı (`rolloutCost`, `cemPlan`)
- `dataset.ts` — hazır veri seti okuyucu (`<ad>.bin` ham 32×32 RGB), ekran kaydırma çiftleri, batch paketleme
- `tasks.ts` — Görev 1 `trainScreen` (+ `evaluateScreen`, `planDemo`), Görev 2 `trainTomato` + `predictRot`
- `weights.ts` — `saveWeights` / `loadWeights`: JSON float dizileri; `weights-screen.json` / `weights-tomato.json`
  (atomik yazma; eksik/bozuk/uyumsuz dosyada `{ok:false, reason}` döner, model değişmez)
- `cli.ts` — komut satırı: `screen`, `tomato` (`--save`, `--load`, `--weights PATH`)
- `fetch-data.py` — hazır veri setlerini indirir → `<veri_dizini>/lewm/*.bin|json`

## Veri (hazır, elle toplama yok)

`python3 packages/daemon/src/lewm-mini/fetch-data.py` (veya `bun run lewm:data`), varsayılan dizin
`~/.local/share/yaren-linux-dive/lewm` (`$YAREN_DATA_DIR/lewm`):

- **Görev 1 — ekran kareleri:** `uoft-cs/cifar10` 100 görüntü (32×32 RGB). Kare çiftleri programatik üretilir:
  eylem `(dx,dy)` ∈ [-2..2]² → sonraki kare = görüntü `(dx,dy)` kaydırılmış (ekran kaydırma benzetimi).
- **Görev 2 — domates:** `jojogo9/freshness_of_fruits_and_veges_256` — **FreshTomato (75)** ve **RottenTomato (75)**,
  32×32 RGB'ye indirilir. Etiket 1 = çürük. Bu bir **sınıflandırma proxy'sidir** (bugünkü taze/çürük durumu);
  **gelecek tahmini değildir** — "yarın çürür mü?" için gerçek bir zamansal (gün gün) veri seti gerekir.

## Çalıştırma

```bash
bun run lewm:data                                   # veri indir (bir kez)
bun run lewm -- screen                              # Görev 1 eğitimi + doğrulama + CEM plan demosu
bun run lewm -- tomato                              # Görev 2 eğitimi + doğrulama
bun run lewm -- screen --save                       # eğit + ağırlıkları kaydet (weights-screen.json)
bun run lewm -- screen --load --save --epochs 10    # varsa ağırlıkları yükle, kaldığı yerden devam et
bun run lewm -- tomato --load --save                # domates için: weights-tomato.json (encoder + head)
# seçenekler: --data DIR --epochs 6 --batch 16 --lr 0.002 --lambda 0.05 --num-proj 128 --weights PATH
bun test packages/daemon/test/lewm-mini.test.ts     # birim/entegrasyon testleri
```
Ağırlık dosyaları: `~/.local/share/yaren-linux-dive/lewm/weights-screen.json` (~23 MB, 1.14M parametre, JSON float
dizileri) ve `weights-tomato.json`. `--load` dosya yoksa/bozuksa "ağırlık yüklenemedi (…)" yazıp sıfırdan başlar.
Not: optimizer (Adam) durumu kaydedilmez — devam ederken Adam momentleri sıfırdan başlar; ağırlıklar ve dolayısıyla
tahmin/loss seviyesi korunur.

## Ölçülen sonuçlar (bu makine: i5, CPU) — ne kanıtlar, ne kanıtlamaz

- Parametre: **1,137,536** (screen) / **1,137,633** (tomato başlık dahil) — 1–2M hedefi içinde.
- **Görev 1 — ekran → sonraki kare latent** (100 CIFAR görüntüsü, 80/20 eğitim/doğrulama, 6 epoch = 90 adım, ~58 sn):
  toplam kayıp **0.633 → 0.250**; SIGReg 12.5 → 3.0; latentStd 0.08 → 0.79; **96/96 aktif** (collapse YOK);
  doğrulama pred MSE ≈ 0.09.
  Bu yalnızca **eğitimin (optimizasyonun) çalıştığını** gösterir: latentler Gaussian ölçeğine yayılıyor ve pred loss
  bir miktar düşüyor. **Kaydırma dinamiği öğrenildi demek DEĞİLDİR.**
- **Görev 2 — domates** (150 görüntü, 6 epoch = 42 adım): BCE **0.829 → 0.003**, doğrulama doğruluğu **%100**.
  Bu bir **sınıflandırma proxy'sidir** (bugünkü Fresh/Rotten etiketi), **gelecek tahmini değildir**.
- **CEM planlama:**
  - Doğrusal latent oyuncakta (birim test) hedef eylem tam bulunuyor — bu sadece planlayıcının doğruluğunu kanıtlar.
  - **Ekran (görüntü) görevinde hedef eylemi BULAMIYOR.** Hedef (2,−1): 6 epoch sonunda plan (9,0), maliyet
    19.30 → 16.55; 12 epoch sonunda plan (2,−8), maliyet 5.12 → 4.97. Yani model dinamiği henüz öğrenmedi;
    CEM de doğru eylemi çıkaramıyor. "Öğrendi" diye yazılmaz.
- **SIGReg gradyanı** sonlu farkla doğrulandı (birim test).
- **Ağırlık kaydet/yükle (ADIM 2):** 12 adım eğit → kaydet → yeni model → yükle: tüm tensörler **birebir aynı**
  (0 fark), değerlendirme kaybı aynı (pred ve sigreg, 1e-10 hassasiyetle), yüklenen modelle devam eğitimi kaydedilen
  kayıp seviyesinden başlıyor (sıfırdan başlangıç kaybına sıçramıyor). Eksik/bozuk/config-uyumsuz dosyada yükleme
  reddedilir, model değişmez. CLI demosu (gerçek veri, `--num-proj 64`, 1 epoch = 15 adım):
  `--save` → 23.0 MB dosya; ardından `--load --save` → "ağırlık yüklendi (1,137,536 parametre) → kaldığı yerden devam",
  eğitim kaybı taze başlangıçta 0.632 iken bu kez **0.428**'den başladı; doğrulama pred 0.219 → 0.132.
  (Bu yalnızca ağırlıkların korunduğunu kanıtlar; **dinamik hâlâ öğrenilmedi** — CEM planı yine yanlış.)
- **Testler:** 8 birim/entegrasyon testi yeşil (parametre, SIGReg, CEM oyuncak, sentetik eğitim, sentetik domates,
  ağırlık kaydet/yükle ×2, domates head kaydet/yükle);
  bu testler **sentetik/küçük veriyle sınamadır — öğrenilmiş dünya modeli kanıtı değildir.**

## Sınırlar / notlar

- **İskelet kuruldu, dinamik henüz öğrenilmedi.** Sıradaki işler: dikkat dağıtıcılı eğitim (ADIM 3), görülmemiş
  kaydırma (unseen shift) testi (ADIM 4).
- Ağırlıklar `--save` ile JSON kaydedilir, `--load` ile yüklenir. Optimizer (Adam) durumu kaydedilmez; devam
  eğitiminde Adam momentleri sıfırdan başlar.
- Görüntüler MLP encoder'a ham piksel olarak girer (CNN/ViT yok); 32×32'de CPU'da hızlı kalsın diye.
- Veri setleri indirilmiş hâlde tutulur (repo'ya girmez, `~/.local/share/yaren-linux-dive/lewm`).
