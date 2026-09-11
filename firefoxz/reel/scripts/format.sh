#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$ROOT_DIR"
export PYTHONDONTWRITEBYTECODE=1

echo "=== 1. Formatting Python Code ==="
python3 scripts/python_formatter.py

echo "=== 2. Formatting JS, HTML, CSS, JSON, Markdown with Prettier ==="
npx prettier --write "{background,content,popup,scripts}/**/*.{js,mjs,css,html,json}" "host/**/*.json" "*.{json,html,css,md}"

echo "=== 3. Cleaning Shell Scripts Whitespace ==="
for file in install.sh scripts/*.sh; do
  if [ -f "$file" ]; then
    sed -i '' 's/[[:space:]]*$//' "$file"
  fi
done

echo "✨ Formatting completed successfully!"
