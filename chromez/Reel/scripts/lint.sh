#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$ROOT_DIR"
export PYTHONDONTWRITEBYTECODE=1

echo "=== 1. Checking Python Code (AST & Logic Linter) ==="
python3 scripts/python_linter.py

echo "=== 2. Checking JavaScript Code (ESLint Logic & Syntax) ==="
npx eslint Reel/background/*.js Reel/content/*.js Reel/popup/*.js

echo "=== 3. Checking JSON Files Validity ==="
python3 -m json.tool Reel/manifest.json >/dev/null
python3 -m json.tool host/com.best.ytdlp.json >/dev/null

echo "=== 4. Checking Shell Scripts Syntax ==="
bash -n install.sh update_id.sh scripts/validate.sh scripts/lint.sh scripts/format.sh

echo "🎉 All Linter checks passed successfully!"
