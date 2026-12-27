#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$ROOT_DIR"
export PYTHONDONTWRITEBYTECODE=1

REPO_ROOT="$(cd "$ROOT_DIR/../../.." && pwd -P)"

./scripts/lint.sh
node "$REPO_ROOT/shared/scripts/test-apps.mjs" --app=reel

echo "Reel validation passed."
