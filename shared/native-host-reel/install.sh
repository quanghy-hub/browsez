#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"

echo "=== REEL NATIVE MESSAGING HOST INSTALLER FOR FIREFOX ==="

HOST_JSON_SRC="$SCRIPT_DIR/host/com.best.ytdlp.json"
HOST_SCRIPT="$SCRIPT_DIR/host/yt_dlp_host.py"

if [[ ! -f "$HOST_JSON_SRC" || ! -f "$HOST_SCRIPT" ]]; then
  echo "ERROR: Native host files are missing under $SCRIPT_DIR/host" >&2
  exit 1
fi

# 1. Set executable permissions on the Python host script.
chmod +x "$HOST_SCRIPT"
echo "[+] Set executable permissions on yt_dlp_host.py"

# 2. Register for Mozilla Firefox
MOZILLA_DIR="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts"
mkdir -p "$MOZILLA_DIR"
python3 - "$HOST_JSON_SRC" "$HOST_SCRIPT" "$MOZILLA_DIR/com.best.ytdlp.json" <<'PY'
import json
import sys

source_path, host_path, destination_path = sys.argv[1:]
with open(source_path, encoding="utf-8") as source:
    manifest = json.load(source)
manifest["path"] = host_path
if "allowed_extensions" not in manifest:
    manifest["allowed_extensions"] = ["reel@quanghy.hub"]
with open(destination_path, "w", encoding="utf-8") as destination:
    json.dump(manifest, destination, indent=2)
    destination.write("\n")
PY
echo "[+] Registered Native Messaging Host for Firefox at: $MOZILLA_DIR/com.best.ytdlp.json"

# 3. Also register for Chromium/Chrome/Helium if those directories exist
for dir in \
  "$HOME/Library/Application Support/net.imput.helium/NativeMessagingHosts" \
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts" \
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"; do
  if [[ -d "$(dirname "$dir")" ]]; then
    mkdir -p "$dir"
    python3 - "$HOST_JSON_SRC" "$HOST_SCRIPT" "$dir/com.best.ytdlp.json" <<'PY'
import json
import sys

source_path, host_path, destination_path = sys.argv[1:]
with open(source_path, encoding="utf-8") as source:
    manifest = json.load(source)
manifest["path"] = host_path
if "allowed_origins" not in manifest:
    manifest["allowed_origins"] = [
        "chrome-extension://kjflcebmfcnimefmhngocimookdgklon/",
        "chrome-extension://hdbkncbjgfkpjccngadabnphkdmndkgo/"
    ]
with open(destination_path, "w", encoding="utf-8") as destination:
    json.dump(manifest, destination, indent=2)
    destination.write("\n")
PY
    echo "[+] Also registered for: $dir/com.best.ytdlp.json"
  fi
done

echo "=============================================="
echo "SUCCESS: Native Messaging Host installed successfully!"
echo "=============================================="
