/**
 * LeWM-mini ağırlık kaydet / yükle — JSON, tensörler float dizisi (çift hassasiyet tam korunur).
 *
 * Varsayılan dosyalar (veri dizini = ~/.local/share/yaren-linux-dive/lewm):
 *   - Görev 1 (ekran):  weights-screen.json
 *   - Görev 2 (domates): weights-tomato.json   (encoder + sınıflandırma başlığı `head`)
 *
 * Save: önce `<path>.tmp` yazılır, sonra atomik rename → yarım dosya kalmaz.
 * Load: dosya yoksa / bozuksa / config uyuşmuyorsa `{ ok:false, reason }` döner (çökmez); tüm tensörler
 * doğrulanmadan hiçbir ağırlık değiştirilmez.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LeWM } from "./model";
import type { Linear, MLP } from "./nn";

export const WEIGHTS_FORMAT = "yaren-lewm-mini-weights";
export const WEIGHTS_VERSION = 1;

type TensorRef = { name: string; arr: Float64Array };

function modelTensors(model: LeWM, head?: Linear): TensorRef[] {
  const out: TensorRef[] = [];
  const lin = (name: string, l: Linear) => {
    out.push({ name: `${name}.W`, arr: l.W });
    out.push({ name: `${name}.b`, arr: l.b });
  };
  const mlp = (name: string, m: MLP) => m.layers.forEach((l, i) => lin(`${name}.${i}`, l));
  lin("enc1", model.enc1);
  lin("enc2", model.enc2);
  mlp("projector", model.projector);
  mlp("actionEnc", model.actionEnc);
  mlp("predictor", model.predictor);
  mlp("predProj", model.predProj);
  if (head) lin("head", head);
  return out;
}

export type SaveWeightsResult = { ok: true; path: string; params: number; bytes: number; savedAt: string };

/** Modelin (ve verilirse domates `head`'inin) tüm ağırlıklarını JSON olarak yaz. */
export function saveWeights(model: LeWM, path: string, opts: { head?: Linear } = {}): SaveWeightsResult {
  const refs = modelTensors(model, opts.head);
  const tensors: Record<string, number[]> = {};
  let params = 0;
  for (const t of refs) {
    tensors[t.name] = Array.from(t.arr);
    params += t.arr.length;
  }
  const savedAt = new Date().toISOString();
  const payload = {
    format: WEIGHTS_FORMAT,
    version: WEIGHTS_VERSION,
    savedAt,
    config: { ...model.cfg },
    params,
    tensors,
  };
  const text = JSON.stringify(payload);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
  return { ok: true, path, params, bytes: text.length, savedAt };
}

export type LoadWeightsResult =
  | { ok: true; path: string; params: number; savedAt?: string }
  | { ok: false; reason: string };

/** Ağırlıkları dosyadan modele yükle. Dosya yok/bozuk/uyumsuzsa {ok:false, reason}; model değişmez. */
export function loadWeights(model: LeWM, path: string, opts: { head?: Linear } = {}): LoadWeightsResult {
  if (!existsSync(path)) return { ok: false, reason: "dosya yok" };
  let data: any;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { ok: false, reason: `geçersiz JSON: ${(e as Error).message.slice(0, 120)}` };
  }
  if (data?.format !== WEIGHTS_FORMAT || data?.version !== WEIGHTS_VERSION) {
    return { ok: false, reason: "biçim/sürüm uyuşmuyor" };
  }
  for (const k of Object.keys(model.cfg) as (keyof LeWM["cfg"])[]) {
    if (Number(data.config?.[k]) !== Number(model.cfg[k])) {
      return { ok: false, reason: `config uyuşmuyor: ${String(k)} (dosya ${data.config?.[k]} ≠ model ${model.cfg[k]})` };
    }
  }
  // Önce HEPSİNİ doğrula (geçici dizilere), sonra tek seferde uygula → yarım yükleme yok.
  const refs = modelTensors(model, opts.head);
  const pending: { arr: Float64Array; values: Float64Array }[] = [];
  let params = 0;
  for (const t of refs) {
    const raw = data.tensors?.[t.name];
    if (!Array.isArray(raw) || raw.length !== t.arr.length) {
      return { ok: false, reason: `tensör uyuşmuyor: ${t.name} (beklenen ${t.arr.length}${Array.isArray(raw) ? `, dosyada ${raw.length}` : ""})` };
    }
    const values = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const v = Number(raw[i]);
      if (!Number.isFinite(v)) return { ok: false, reason: `geçersiz sayı: ${t.name}[${i}]` };
      values[i] = v;
    }
    pending.push({ arr: t.arr, values });
    params += raw.length;
  }
  for (const p of pending) p.arr.set(p.values);
  return { ok: true, path, params, savedAt: typeof data.savedAt === "string" ? data.savedAt : undefined };
}
