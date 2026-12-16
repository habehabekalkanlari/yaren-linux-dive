#!/bin/bash
# Yaren yerel kulak (Earlybird-29M) — Python ortamı + model dosyaları.
# Kullanım: bash packages/daemon/src/voice/setup-venv.sh
#
# Not: Bu betik yalnızca kurulumda bir kez çalışır (pip + model indirme). Daemon çalışırken
# ağ trafiği yoktur; ses ve model bu makinede kalır.
set -euo pipefail

DATA="${YAREN_DATA_DIR:-$HOME/.local/share/yaren-linux-dive}"
VDIR="$DATA/voice/venv"
HERE="$(cd "$(dirname "$0")" && pwd)"
MODEL="$HERE/model"
BASE="https://huggingface.co/sahilmahendrakar/Earlybird-29M/resolve/main"

if [ ! -x "$VDIR/bin/python3" ]; then
  mkdir -p "$DATA/voice"
  /usr/bin/python3 -m venv "$VDIR"
fi

"$VDIR/bin/python3" -m pip install --quiet --upgrade pip
"$VDIR/bin/python3" -m pip install torch --index-url https://download.pytorch.org/whl/cpu
"$VDIR/bin/python3" -m pip install "transformers>=5" numpy safetensors

if [ ! -f "$MODEL/earlybird.safetensors" ]; then
  mkdir -p "$MODEL"
  [ -f "$HERE/earlybird.py" ] || curl -sSL -o "$HERE/earlybird.py" "$BASE/earlybird.py"
  for f in config.json generation_config.json tokenizer.json tokenizer_config.json LICENSE NOTICE; do
    [ -f "$MODEL/$f" ] || curl -sSL -o "$MODEL/$f" "$BASE/$f"
  done
  curl -sSL -o "$MODEL/earlybird.safetensors" "$BASE/earlybird.safetensors"
fi

"$VDIR/bin/python3" - <<'PY'
import torch, transformers, numpy, safetensors
print("hazır: torch", torch.__version__, "transformers", transformers.__version__, "numpy", numpy.__version__, "safetensors", safetensors.__version__)
PY
