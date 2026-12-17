#!/usr/bin/env python3
"""Yaren yerel kulak — Earlybird-29M akış worker'ı (MIT, https://huggingface.co/sahilmahendrakar/Earlybird-29M).

Giriş (canlı mod): stdin'den ham PCM — 16 kHz, mono, s16le (parec/arecord çıktısı).
  Worker 80 ms'lik (1280 örnek = 2560 bayt) adımlara böler; metin değiştikçe güncelleme basar
  (aynı metin tekrar edilmez), final her zaman gider.
Çıkış: stdout'a satır başına bir JSON (JSON Lines):
  {"ev":"ready","loadMs":1234,"threads":1,"sr":16000,"step":1280}
  {"ev":"update","t":1.23,"text":"open chrome","words":[["open",0.97],["chrome",0.91]],"guess":[["now",0.4]]}
  {"ev":"final","t":3.2,"text":"...","words":[...],"guess":[...]}
  {"ev":"error","message":"..."}

Test modu: --wav dosya.wav (16 kHz mono s16le WAV) → aynı olayları basar ve çıkar.
Ses bu makineden çıkmaz; model yerel dosyalardan yüklenir (ağ yok).
"""
import argparse
import json
import os
import sys
import time
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def to_f32(pcm_bytes):
    import numpy as np

    n = len(pcm_bytes) // 2
    if n == 0:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(pcm_bytes[: n * 2], dtype="<i2").astype(np.float32) / 32768.0


def update_obj(u, final=False):
    return {
        "ev": "final" if final else "update",
        "t": u.time,
        "text": u.text,
        "words": [[w, round(float(p), 4)] for w, p in u.words],
        "guess": [[w, round(float(p), 4)] for w, p in u.guess],
    }


def main():
    ap = argparse.ArgumentParser(description="Earlybird-29M streaming worker (Yaren local ear)")
    ap.add_argument("--model", default=os.path.join(HERE, "model"))
    ap.add_argument("--threads", type=int, default=1)
    ap.add_argument("--wav", default=None, help="test: 16 kHz mono PCM WAV akıt")
    ap.add_argument("--no-guess", action="store_true")
    ap.add_argument("--language", default=os.environ.get("YAREN_STT_LANG", "tr"))
    a = ap.parse_args()

    from earlybird import Earlybird, STEP, SR

    t0 = time.time()
    eb = Earlybird.from_pretrained(a.model, threads=a.threads)
    # Earlybird-29M İngilizce-only bir modeldir; Türkçe kilidi daemon çıktı kapısında uygulanır.
    emit({"ev": "ready", "loadMs": int((time.time() - t0) * 1000), "threads": a.threads, "sr": SR, "step": STEP, "lang": a.language})

    stream = eb.stream(guess=0 if a.no_guess else 2)

    last_sig = None

    def emit_update(u, final=False):
        # Değişmeyen metni tekrar gönderme (80 ms'de bir aynı güncelleme gelmesin); final her zaman gider.
        nonlocal last_sig
        obj = update_obj(u, final=final)
        sig = (obj["text"], tuple(map(tuple, obj["words"])))
        if not final and sig == last_sig:
            return
        last_sig = sig
        emit(obj)

    if a.wav:
        w = wave.open(a.wav, "rb")
        if w.getnchannels() != 1 or w.getframerate() != SR or w.getsampwidth() != 2:
            emit({
                "ev": "error",
                "message": f"WAV 16 kHz mono s16le olmalı (kanal={w.getnchannels()} hız={w.getframerate()} bit={w.getsampwidth() * 8})",
            })
            return 2
        while True:
            b = w.readframes(STEP)
            if not b:
                break
            for u in stream.feed(to_f32(b)):
                emit_update(u)
        emit_update(stream.finish(), final=True)
        return 0

    # canlı: stdin ham PCM (80 ms'lik dilimler; read(n) n bayt gelene kadar bekler)
    stdin = sys.stdin.buffer
    carry = b""
    while True:
        chunk = stdin.read(STEP * 2)
        if not chunk:
            break
        buf = carry + chunk
        even = len(buf) - (len(buf) % 2)
        carry = buf[even:]
        if even:
            for u in stream.feed(to_f32(buf[:even])):
                emit_update(u)
    emit_update(stream.finish(), final=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except BrokenPipeError:
        sys.exit(0)
    except Exception as e:  # noqa: BLE001
        emit({"ev": "error", "message": f"{type(e).__name__}: {e}"})
        sys.exit(1)
