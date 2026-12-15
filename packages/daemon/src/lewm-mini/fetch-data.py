#!/usr/bin/env python3
"""LeWM-mini veri hazırlığı: HAZIR veri setlerini indirir, 32x32 RGB ham bayta çevirir (elle veri toplama yok).

- Ekran kareleri (görev 1): CIFAR-10 (uoft-cs/cifar10) — 100 görüntü 32x32 RGB -> screen.bin + screen.json
- Domates çürüklüğü (görev 2): jojogo9/freshness_of_fruits_and_veges_256 — FreshTomato (label 11) / RottenTomato (label 23)
  -> tomato.bin + tomato.json  (label: 0 = taze, 1 = çürük/"yarın çürür")

Kullanım:
  python3 fetch-data.py [--out DIR] [--cifar-n 100] [--tomato-per-class 75]

Çıktı biçimi: <ad>.bin = n * 32*32*3 uint8 ham RGB (satır sırası: kare), <ad>.json = {n, shape, source, labels, ...}
"""
import argparse
import io
import json
import os
import sys
import time
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image

HF = "https://datasets-server.huggingface.co"
SIZE = 32


def get_bytes(url: str, tries: int = 3) -> bytes:
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "yaren-lewm-mini/1.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(0.8 * (i + 1))
    raise RuntimeError(f"indirilemedi: {url[:90]} — {last}")


def get_json(url: str):
    return json.loads(get_bytes(url).decode("utf-8"))


def to_rgb32(img_bytes: bytes) -> np.ndarray:
    im = Image.open(io.BytesIO(img_bytes)).convert("RGB").resize((SIZE, SIZE), Image.BILINEAR)
    return np.asarray(im, dtype=np.uint8)


def write_dataset(out_dir: str, name: str, imgs: np.ndarray, meta: dict):
    os.makedirs(out_dir, exist_ok=True)
    bin_path = os.path.join(out_dir, f"{name}.bin")
    json_path = os.path.join(out_dir, f"{name}.json")
    imgs = np.ascontiguousarray(imgs, dtype=np.uint8)
    with open(bin_path, "wb") as f:
        f.write(imgs.tobytes())
    meta = dict(meta)
    meta.update({"n": int(imgs.shape[0]), "shape": [SIZE, SIZE, 3], "bin": os.path.basename(bin_path)})
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False)
    print(f"  -> {bin_path} ({os.path.getsize(bin_path)} bayt), {json_path}")


def fetch_cifar(out_dir: str, n: int):
    print(f"[screen] CIFAR-10 (uoft-cs/cifar10) — {n} görüntü")
    rows = []
    offset = 0
    while len(rows) < n:
        length = min(100, n - len(rows))
        url = f"{HF}/rows?dataset=uoft-cs/cifar10&config=plain_text&split=train&offset={offset}&length={length}"
        d = get_json(url)
        rows.extend(d["rows"])
        offset += length
    imgs = np.zeros((n, SIZE, SIZE, 3), dtype=np.uint8)
    labels = []
    for i, r in enumerate(rows[:n]):
        row = r["row"]
        imgs[i] = to_rgb32(get_bytes(row["img"]["src"]))
        labels.append(int(row["label"]))
        if (i + 1) % 25 == 0:
            print(f"  {i + 1}/{n}")
    write_dataset(out_dir, "screen", imgs, {"source": "uoft-cs/cifar10", "kind": "screen-frames", "labels": labels})


def fetch_tomato(out_dir: str, per_class: int):
    print(f"[tomato] freshness_of_fruits_and_veges_256 — FreshTomato/RottenTomato, sınıf başına {per_class}")
    # Sınıf indeksleri: 11 = FreshTomato, 23 = RottenTomato (first-rows'tan doğrulandı)
    classes = [(0, 11, "FreshTomato"), (1, 23, "RottenTomato")]
    imgs = []
    labels = []
    for label, label_id, name in classes:
        rows = []
        offset = 0
        while len(rows) < per_class:
            length = min(100, per_class - len(rows))
            where = urllib.parse.quote(f'"label"={label_id}')
            url = f"{HF}/filter?dataset=jojogo9/freshness_of_fruits_and_veges_256&config=default&split=train&where={where}&offset={offset}&length={length}"
            d = get_json(url)
            got = d.get("rows", [])
            if not got:
                break
            rows.extend(got)
            offset += length
        if len(rows) < per_class:
            print(f"  UYARI: {name} için istenen {per_class}, bulunan {len(rows)}")
        for i, r in enumerate(rows[:per_class]):
            im = to_rgb32(get_bytes(r["row"]["image"]["src"]))
            imgs.append(im)
            labels.append(label)
        print(f"  {name}: {len(rows[:per_class])} görüntü")
    arr = np.stack(imgs, axis=0)
    write_dataset(
        out_dir,
        "tomato",
        arr,
        {
            "source": "jojogo9/freshness_of_fruits_and_veges_256",
            "kind": "tomato-fresh-rotten",
            "labels": labels,
            "classes": ["fresh", "rotten"],
            "label_map": {0: "FreshTomato", 1: "RottenTomato"},
        },
    )


def main():
    ap = argparse.ArgumentParser()
    default_out = os.path.join(os.environ.get("YAREN_DATA_DIR", os.path.expanduser("~/.local/share/yaren-linux-dive")), "lewm")
    ap.add_argument("--out", default=default_out)
    ap.add_argument("--cifar-n", type=int, default=100)
    ap.add_argument("--tomato-per-class", type=int, default=75)
    args = ap.parse_args()
    print(f"hedef dizin: {args.out}")
    fetch_cifar(args.out, args.cifar_n)
    fetch_tomato(args.out, args.tomato_per_class)
    print("bitti.")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        print("HATA:", e, file=sys.stderr)
        sys.exit(1)
