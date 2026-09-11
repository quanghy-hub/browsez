#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$ROOT_DIR"
export PYTHONDONTWRITEBYTECODE=1

./scripts/lint.sh
python3 -m unittest discover -s tests -p 'test_*.py'

echo "Reel validation passed."
