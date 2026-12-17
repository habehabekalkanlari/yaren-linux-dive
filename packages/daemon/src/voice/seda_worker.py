#!/usr/bin/env python3
"""Yaren yerel kulak — Seda Türkçe akış worker'ı (atasoglu/seda-v0.2, CC-BY-SA-4.0).

Giriş (canlı mod): stdin'den ham PCM — 16 kHz, mono, s16le (parec/arecord çıktısı).
  Worker 80 ms'lik (1280 örnek = 2560 bayt) adımlarla okur; float32 [-1, 1]'e çevirip
  sedalib akışına verir. Metin değiştikçe güncelleme basar.
Çıkış: stdout'a satır başına bir JSON (JSON Lines):
  {"ev":"ready","loadMs":1234,"threads":1,"sr":16000,"step":1280,"lang":"tr"}
  {"ev":"update","t":1.23,"text":"...","words":[],"guess":[]}
  {"ev":"final","t":3.2,"text":"...","words":[["kelime",0.93]],"guess":[]}
  {"ev":"error","message":"..."}

Oturum başına tek final: VAD uç noktası (`is_endpoint`) gelince ya da stdin kapanınca (EOF)
final basılır ve çıkar. Model yerel dizinden yüklenir; çalışma anında ağ yoktur.

Test modu: --wav dosya.wav (16 kHz mono s16le WAV) → aynı olayları basar ve çıkar.
"""
import argparse
import json
import os
import sys
import time
import wave
from array import array

SR = 16000
STEP = 1280


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def to_f32(pcm_bytes):
    pcm = array("h")
    pcm.frombytes(pcm_bytes[: len(pcm_bytes) - (len(pcm_bytes) % 2)])
    if sys.byteorder != "little":
        pcm.byteswap()
    return array("f", (v / 32768.0 for v in pcm))


def words_of(utt):
    return [
        [w.text, round(float(w.confidence if w.confidence is not None else w.score), 4)]
        for w in utt.words
    ]


def main():
    ap = argparse.ArgumentParser(description="Seda Türkçe streaming worker (Yaren local ear)")
    ap.add_argument(
        "--model",
        default=os.environ.get(
            "YAREN_SEDA_MODEL",
            os.path.expanduser("~/.local/share/yaren-linux-dive/voice-seda/model"),
        ),
    )
    ap.add_argument("--threads", type=int, default=1)
    ap.add_argument("--mode", default="balanced", choices=["fast", "balanced", "accurate"])
    ap.add_argument("--wav", default=None, help="test: 16 kHz mono PCM WAV akıt")
    ap.add_argument(
        "--language",
        default=os.environ.get("YAREN_STT_LANG", "tr"),
        help="kabul edilir, yok sayılır (model Türkçe-only)",
    )
    a = ap.parse_args()

    from sedalib import Recognizer

    t0 = time.time()
    recognizer = Recognizer(a.model, mode=a.mode, num_threads=a.threads)
    emit(
        {
            "ev": "ready",
            "loadMs": int((time.time() - t0) * 1000),
            "threads": a.threads,
            "sr": SR,
            "step": STEP,
            "lang": "tr",
        }
    )

    stream = recognizer.stream()
    state = {"seconds": 0.0, "last_text": "", "done": False}

    def emit_final(utt):
        text = utt.finalize()
        emit(
            {
                "ev": "final",
                "t": round(state["seconds"], 3),
                "text": text,
                "words": words_of(utt),
                "guess": [],
            }
        )
        state["done"] = True

    def feed(pcm):
        samples = to_f32(pcm)
        state["seconds"] += len(samples) / SR
        partial = stream.accept(samples, SR)
        if partial and partial != state["last_text"]:
            state["last_text"] = partial
            emit(
                {
                    "ev": "update",
                    "t": round(state["seconds"], 3),
                    "text": partial,
                    "words": [],
                    "guess": [],
                }
            )
        if stream.is_endpoint:
            emit_final(stream.cut())
            return True
        return False

    if a.wav:
        w = wave.open(a.wav, "rb")
        if w.getnchannels() != 1 or w.getframerate() != SR or w.getsampwidth() != 2:
            emit(
                {
                    "ev": "error",
                    "message": f"WAV 16 kHz mono s16le olmalı (kanal={w.getnchannels()} hız={w.getframerate()} bit={w.getsampwidth() * 8})",
                }
            )
            return 2
        while not state["done"]:
            b = w.readframes(STEP)
            if not b:
                break
            if feed(b):
                break
        if not state["done"]:
            # Stream.finish() yalnızca metin döndürür; kelimeleri de almak için aynı yolu
            # izleyip Utterance'ı doğrudan alıyoruz (finish() = _finish().finalize()).
            emit_final(stream._finish())
        return 0

    stdin = sys.stdin.buffer
    carry = b""
    while not state["done"]:
        chunk = stdin.read(STEP * 2)
        if not chunk:
            break
        buf = carry + chunk
        even = len(buf) - (len(buf) % 2)
        carry = buf[even:]
        if even and feed(buf[:even]):
            break
    if not state["done"]:
        emit_final(stream._finish())
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except BrokenPipeError:
        sys.exit(0)
    except Exception as e:  # noqa: BLE001
        emit({"ev": "error", "message": f"{type(e).__name__}: {e}"})
        sys.exit(1)
