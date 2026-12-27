#!/usr/bin/env python3
"""
Yaren wake-word worker prototipi (openWakeWord, ONNX).

Protokol:
  stdin : 16 kHz mono s16le PCM, 80 ms'lik parçalar (1280 örnek = 2560 bayt)
  stdout: JSON satırları
    {"ev":"ready","model":...,"threshold":...}
    {"ev":"wake","score":...,"t":...}   (skor >= eşik; 2 sn soğuma)
  --wav modu: WAV dosyasını işler, her parça için skor + wake olayı basar.

Kullanım:
  python wake_worker.py --model <hey_jarvis.onnx> [--threshold 0.5]
  python wake_worker.py --model <hey_jarvis.onnx> --wav test.wav
"""
import argparse
import json
import os
import sys
import wave

import numpy as np
from openwakeword.model import Model

SAMPLE_RATE = 16000
CHUNK_SAMPLES = 1280  # 80 ms
CHUNK_BYTES = CHUNK_SAMPLES * 2
COOLDOWN_S = 2.0
DEBUG_INTERVAL_S = 1.0


def emit(obj: dict) -> None:
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def load_model(model_path: str) -> Model:
    model_dir = os.path.dirname(os.path.abspath(model_path))
    melspec = os.path.join(model_dir, "melspectrogram.onnx")
    embedding = os.path.join(model_dir, "embedding_model.onnx")
    kwargs = {"wakeword_models": [model_path]}
    if os.path.exists(melspec):
        kwargs["melspec_model_path"] = melspec
    if os.path.exists(embedding):
        kwargs["embedding_model_path"] = embedding
    try:
        return Model(**kwargs)
    except TypeError:
        kwargs = {"wakeword_model_paths": [model_path]}
        if os.path.exists(melspec):
            kwargs["melspec_onnx_model_path"] = melspec
        if os.path.exists(embedding):
            kwargs["embedding_onnx_model_path"] = embedding
        return Model(**kwargs)


def score_chunk(model: Model, samples: np.ndarray) -> float:
    preds = model.predict(samples)
    if not preds:
        return 0.0
    return float(max(float(v) for v in preds.values()))


def process_stream(model: Model, threshold: float) -> None:
    last_wake: float | None = None
    debug = os.environ.get("YAREN_WAKE_DEBUG") == "1"
    debug_max = 0.0
    last_debug_t = 0.0
    total_samples = 0
    buf = b""
    stdin = sys.stdin.buffer
    while True:
        chunk = stdin.read(CHUNK_BYTES - len(buf))
        if not chunk:
            break
        buf += chunk
        if len(buf) < CHUNK_BYTES:
            continue
        samples = np.frombuffer(buf, dtype=np.int16).copy()
        buf = b""
        total_samples += CHUNK_SAMPLES
        t = round(total_samples / SAMPLE_RATE, 3)
        score = score_chunk(model, samples)
        if debug:
            if score > debug_max:
                debug_max = score
            if t - last_debug_t >= DEBUG_INTERVAL_S:
                last_debug_t = t
                emit({"ev": "score", "t": t, "score": round(debug_max, 4)})
                debug_max = 0.0
        if t >= 1.5 and score >= threshold and (last_wake is None or t - last_wake >= COOLDOWN_S):
            last_wake = t
            emit({"ev": "wake", "score": round(score, 4), "t": t})


def read_wav_16k(path: str) -> np.ndarray:
    with wave.open(path, "rb") as wf:
        channels = wf.getnchannels()
        width = wf.getsampwidth()
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    if width != 2:
        raise ValueError(f"WAV 16-bit PCM olmalı (sampwidth={width})")
    samples = np.frombuffer(raw, dtype=np.int16)
    if channels > 1:
        samples = samples.reshape(-1, channels).astype(np.float32).mean(axis=1).astype(np.int16)
    if sr != SAMPLE_RATE:
        n_out = max(1, int(round(len(samples) * SAMPLE_RATE / sr)))
        x_old = np.linspace(0.0, 1.0, len(samples), endpoint=False)
        x_new = np.linspace(0.0, 1.0, n_out, endpoint=False)
        samples = np.interp(x_new, x_old, samples.astype(np.float32)).astype(np.int16)
    return samples


def process_wav(model: Model, threshold: float, path: str) -> None:
    samples = read_wav_16k(path)
    last_wake: float | None = None
    total = 0
    for start in range(0, len(samples), CHUNK_SAMPLES):
        chunk = samples[start : start + CHUNK_SAMPLES]
        if len(chunk) < CHUNK_SAMPLES:
            chunk = np.pad(chunk, (0, CHUNK_SAMPLES - len(chunk)))
        total += CHUNK_SAMPLES
        t = round(total / SAMPLE_RATE, 3)
        score = score_chunk(model, chunk)
        emit({"ev": "score", "t": t, "score": round(score, 4)})
        if score >= threshold and (last_wake is None or t - last_wake >= COOLDOWN_S):
            last_wake = t
            emit({"ev": "wake", "score": round(score, 4), "t": t})


def main() -> int:
    ap = argparse.ArgumentParser(description="Yaren wake-word worker (openWakeWord ONNX)")
    ap.add_argument(
        "--model",
        default=os.path.expanduser("~/.local/share/yaren-linux-dive/voice-wake/models/hey_jarvis_v0.1.onnx"),
        help="hey_jarvis ONNX model yolu",
    )
    ap.add_argument("--threshold", type=float, default=0.5, help="wake eşiği (varsayılan 0.5)")
    ap.add_argument("--wav", default=None, help="WAV dosyasını işle (test modu)")
    args = ap.parse_args()

    if not os.path.exists(args.model):
        print(f"model bulunamadı: {args.model}", file=sys.stderr)
        return 2

    model = load_model(args.model)
    emit({"ev": "ready", "model": os.path.basename(args.model), "threshold": args.threshold})

    if args.wav:
        process_wav(model, args.threshold, args.wav)
    else:
        process_stream(model, args.threshold)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
