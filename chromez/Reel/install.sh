#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"

echo "=== REEL NATIVE MESSAGING HOST INSTALLER ==="

HOST_JSON_SRC="$SCRIPT_DIR/host/com.best.ytdlp.json"
HOST_SCRIPT="$SCRIPT_DIR/host/yt_dlp_host.py"

if [[ ! -f "$HOST_JSON_SRC" || ! -f "$HOST_SCRIPT" ]]; then
  echo "ERROR: Native host files are missing under $SCRIPT_DIR/host" >&2
  exit 1
fi

# 1. Set executable permissions on the Python host script.
chmod +x "$HOST_SCRIPT"
echo "[+] Set executable permissions on yt_dlp_host.py"

# 2. Generate browser-specific copies with the absolute host path.
for dir in \
  "$HOME/Library/Application Support/net.imput.helium/NativeMessagingHosts" \
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts" \
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"; do
  mkdir -p "$dir"
  python3 - "$HOST_JSON_SRC" "$HOST_SCRIPT" "$dir/com.best.ytdlp.json" <<'PY'
import json
import sys

source_path, host_path, destination_path = sys.argv[1:]
with open(source_path, encoding="utf-8") as source:
    manifest = json.load(source)
manifest["path"] = host_path
with open(destination_path, "w", encoding="utf-8") as destination:
    json.dump(manifest, destination, indent=2)
    destination.write("\n")
PY
done
echo "[+] Registered Native Messaging Host configuration with path: $HOST_SCRIPT"

echo "=============================================="
echo "SUCCESS: Native Messaging Host installed successfully!"
echo "=============================================="
