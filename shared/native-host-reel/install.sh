#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"

echo "=== REEL NATIVE MESSAGING HOST INSTALLER (FIREFOX + CHROMIUM) ==="

# Lives in shared/native-host-reel; Firefox and Chromium register this physical path.
HOST_DIR="$SCRIPT_DIR/host"
[[ -d "$HOST_DIR" ]] || HOST_DIR="$SCRIPT_DIR"
# Resolve to the physical shared directory so every installer registers the
# same path and they never clobber each other with different hosts.
HOST_DIR="$(cd "$HOST_DIR" && pwd -P)"

HOST_JSON_SRC="$HOST_DIR/com.best.ytdlp.json"
HOST_SCRIPT="$HOST_DIR/yt_dlp_host.py"

if [[ ! -f "$HOST_JSON_SRC" || ! -f "$HOST_SCRIPT" ]]; then
  echo "ERROR: Native host files are missing under $HOST_DIR" >&2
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
manifest.pop("allowed_origins", None)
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
manifest.pop("allowed_extensions", None)
if "allowed_origins" not in manifest:
    manifest["allowed_origins"] = [
        "chrome-extension://ojalilenaddmamljnefpdinakhgiddkl/",
        "chrome-extension://hdbkncbjgfkpjccngadabnphkdmndkgo/"
    ]
with open(destination_path, "w", encoding="utf-8") as destination:
    json.dump(manifest, destination, indent=2)
    destination.write("\n")
PY
    echo "[+] Also registered for: $dir/com.best.ytdlp.json"
  fi
done

# Private state (cookies, job scripts) and logs live outside the extension tree.
mkdir -p "$HOME/.cache/reel" "$HOME/Library/Logs/Reel"
chmod 700 "$HOME/.cache/reel" "$HOME/Library/Logs/Reel"

echo "=============================================="
echo "SUCCESS: Native Messaging Host installed successfully!"
echo "=============================================="
