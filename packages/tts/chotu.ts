/**
 * Chotu v0.3 English TTS - offline only, no cloud, no network.
 * Facts from packages/tts/models/: config.json (24000 Hz, chunk 8, 12 in / 10 out streaming
 * graph, voices[]), vocab.json (phoneme model: char -> id, IPA symbols), .onnx (int8 weights).
 * The 224-d voice_vec is NOT shipped: add models/voices.json -> { "af_heart": [224 floats] }.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MODELS = join(import.meta.dir, "models");
const MODEL_PATH = join(MODELS, "chotu_tts_v0_3_int8_all.onnx");
const VOICE_DIM = 224;

type Spec = { name: string; type: string; shape: (number | string)[] };
type Cfg = { sample_rate: number; chunk_size_default: number; voices: string[]; io_schema: { inputs: Spec[] } };

let cfgCache: Cfg | null = null;
let vocabCache: Map<string, number> | null = null;
let voicesCache: Record<string, number[]> | null = null;
let sessionCache: any = null;

export function isChotuAvailable(): boolean {
  return existsSync(MODEL_PATH);
}

export function chotuConfig(): Cfg {
  if (!cfgCache) cfgCache = JSON.parse(readFileSync(join(MODELS, "config.json"), "utf8")) as Cfg;
  return cfgCache;
}

/** vocab.json maps IPA symbol -> id; length is the real vocabulary size. */
export function chotuVocab(): Map<string, number> {
  if (!vocabCache) {
    const raw = JSON.parse(readFileSync(join(MODELS, "vocab.json"), "utf8")) as Record<string, number>;
    vocabCache = new Map(Object.entries(raw));
  }
  return vocabCache;
}

/** English text -> vocab ids via espeak-ng IPA; unknown symbols are skipped, never invented. */
export function chotuTokenize(text: string): number[] {
  const r = spawnSync("espeak-ng", ["-q", "--ipa", "-v", "en-us", "--stdin"], { input: text, encoding: "utf8" });
  if (r.error || r.status !== 0) {
    const why = r.error ? r.error.message : (r.stderr || "").trim() || "not found";
    throw new Error(`Chotu needs espeak-ng to phonemize English (${why})`);
  }
  const v = chotuVocab();
  const ids: number[] = [];
  for (const ch of r.stdout.replace(/\s+/g, " ").trim()) {
    const id = v.get(ch);
    if (id !== undefined) ids.push(id);
  }
  return ids;
}
let ortCache: any = null;
function voiceVec(voice: string): Float32Array {
  if (!voicesCache) {
    const p = join(MODELS, "voices.json");
    voicesCache = existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Record<string, number[]>) : {};
    if (!existsSync(p)) console.warn(`[chotu] ${p} missing; speaker vectors fall back to zeros`);
  }
  const v = voicesCache[voice];
  if (Array.isArray(v) && v.length === VOICE_DIM) return Float32Array.from(v);
  console.warn(`[chotu] no speaker vector for "${voice}"; using zeros(${VOICE_DIM})`);
  return new Float32Array(VOICE_DIM);
}
async function ortModule(): Promise<any> {
  if (ortCache) return ortCache;
  try {
    return (ortCache = await import("onnxruntime-node"));
  } catch {
    throw new Error("onnxruntime-node not installed: run `bun install` in yaren-linux-dive");
  }
}
async function loadSession(): Promise<any> {
  if (!sessionCache) sessionCache = await (await ortModule()).InferenceSession.create(MODEL_PATH, { executionProviders: ["cpu"] });
  return sessionCache;
}
function initState(ort: any, inputs: Spec[]): Record<string, any> {
  const given = new Set(["phoneme_chunk", "voice_vec", "commit_len"]), state: Record<string, any> = {};
  for (const s of inputs) {
    if (given.has(s.name)) continue;
    const shape = s.shape as number[], n = shape.reduce((a, b) => a * b, 1), i64 = s.type === "tensor(int64)";
    state[s.name] = new ort.Tensor(i64 ? "int64" : "float32", i64 ? new BigInt64Array(n) : new Float32Array(n), shape);
  }
  return state;
}
function wav(pcm: Float32Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36);
  b.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), 44 + i * 2);
  return b;
}
export async function speakEnglish(text: string, voice = "af_heart"): Promise<Buffer | Uint8Array> {
  if (!isChotuAvailable()) throw new Error("Chotu model not found in packages/tts/models/");
  const c = chotuConfig(), ids = chotuTokenize(text), vec = voiceVec(voice);
  if (!ids.length) throw new Error("Chotu: the text produced no known phonemes");
  const ort = await ortModule(), session = await loadSession();
  let state = initState(ort, c.io_schema.inputs);
  const frames: Float32Array[] = [], step = Math.max(1, c.chunk_size_default);
  for (let i = 0; i < ids.length; i += step) {
    const chunk = ids.slice(i, i + step);
    const out = await session.run({ ...state,
      phoneme_chunk: new ort.Tensor("int64", BigInt64Array.from(chunk, (n) => BigInt(n)), [1, chunk.length]),
      voice_vec: new ort.Tensor("float32", vec, [1, VOICE_DIM]),
      commit_len: new ort.Tensor("int64", BigInt64Array.from([BigInt(chunk.length)]), [1]) });
    frames.push(out.audio_chunk.data as Float32Array);
    for (const k of Object.keys(out)) if (k.startsWith("new_")) state[k.slice(4)] = out[k];
  }
  const pcm = new Float32Array(frames.reduce((n, f) => n + f.length, 0));
  let at = 0;
  for (const f of frames) { pcm.set(f, at); at += f.length; }
  return wav(pcm, c.sample_rate);
}
