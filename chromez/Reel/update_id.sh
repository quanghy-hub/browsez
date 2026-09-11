#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"

if [[ $# -ne 1 ]]; then
  echo "Usage: ./update_id.sh <EXTENSION_ID>"
  exit 1
fi

EXT_ID="$1"
if [[ ! "$EXT_ID" =~ ^[a-p]{32}$ ]]; then
  echo "ERROR: Chrome extension ID must contain exactly 32 letters from a to p." >&2
  exit 1
fi
echo "Updating Extension ID to: $EXT_ID"

HOST_JSON="$SCRIPT_DIR/host/com.best.ytdlp.json"
DEFAULT_EXTENSION_ID="hdbkncbjgfkpjccngadabnphkdmndkgo"

python3 - "$HOST_JSON" "$EXT_ID" "$DEFAULT_EXTENSION_ID" <<'PY'
import json
import sys

manifest_path, extension_id, default_extension_id = sys.argv[1:]
with open(manifest_path, encoding="utf-8") as source:
    manifest = json.load(source)
ids = list(dict.fromkeys([extension_id, default_extension_id]))
manifest["allowed_origins"] = [f"chrome-extension://{item}/" for item in ids]
with open(manifest_path, "w", encoding="utf-8") as destination:
    json.dump(manifest, destination, indent=2)
    destination.write("\n")
PY

"$SCRIPT_DIR/install.sh"
echo "SUCCESS: Extension ID updated and host configs reinstalled."
