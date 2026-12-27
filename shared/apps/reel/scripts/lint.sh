#!/bin/bash
set -euo pipefail

# Layout: this app is shared/apps/reel; the native host is shared/native-host-reel.
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
HOST_DIR="$(cd "$ROOT_DIR/../../native-host-reel" && pwd -P)"
cd "$ROOT_DIR"
export PYTHONDONTWRITEBYTECODE=1

echo "=== 1. Checking Python Code (AST & Logic Linter) ==="
REEL_HOST_DIR="$HOST_DIR" python3 scripts/python_linter.py

echo "=== 2. Checking JavaScript Code (ESLint Logic & Syntax) ==="
npx eslint background/*.js content/*.js popup/*.js "downloads/**/*.js"

echo "=== 3. Checking JSON Files Validity ==="
python3 -m json.tool manifest.json >/dev/null
python3 -m json.tool "$HOST_DIR/com.best.ytdlp.json" >/dev/null

echo "=== 4. Checking Shell Scripts Syntax ==="
bash -n "$HOST_DIR/install.sh" scripts/validate.sh scripts/lint.sh scripts/format.sh

echo "Reel lint passed."
