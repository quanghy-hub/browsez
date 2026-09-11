import json
import os
import shutil
import struct
import sys

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
COOKIE_FILE = os.path.join(os.path.dirname(BASE_DIR), "cookies.txt")
LOG_FILE = "/tmp/reel-ytdlp-host.log"

YTDLP_BIN = "/opt/homebrew/bin/yt-dlp"
GALLERYDL_BIN = "/opt/homebrew/bin/gallery-dl"
ARIA2C_BIN = "/opt/homebrew/bin/aria2c"
SPOTDL_BIN = os.path.expanduser("~/.local/bin/spotdl")
SUBLIMINAL_BIN = os.path.expanduser("~/.local/bin/subliminal")
MPV_BIN = "/opt/homebrew/bin/mpv"

NATIVE_HOST_PATH = os.pathsep.join([
    os.path.expanduser("~/.local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
])

COOKIE_REFRESH_INTERVAL_SECONDS = 30 * 60
MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024
YTDLP_COMMON_ARGS = ["--retries", "10", "--fragment-retries", "10", "--retry-sleep", "2"]

CLI_SPECS = {
    "ytdlp": (YTDLP_BIN, ["--version"]),
    "gallery-dl": (GALLERYDL_BIN, ["--version"]),
    "aria2c": (ARIA2C_BIN, ["--version"]),
    "spotdl": (SPOTDL_BIN, ["--version"]),
    "subliminal": (SUBLIMINAL_BIN, ["--version"]),
    "mpv": (MPV_BIN, ["--version"]),
}

URL_DOWNLOADERS = {"ytdlp", "gallery-dl", "aria2c"}
DOWNLOADERS = URL_DOWNLOADERS | {"spotdl", "subliminal"}


def native_env():
    env = os.environ.copy()
    env["PATH"] = NATIVE_HOST_PATH
    return env


def resolve_executable(path):
    if os.path.exists(path) and os.access(path, os.X_OK):
        return path
    return shutil.which(os.path.basename(path), path=NATIVE_HOST_PATH) or ""


def log_event(message):
    try:
        with open(LOG_FILE, "a") as file:
            file.write(message.rstrip() + "\n")
    except Exception:
        pass


def read_message():
    try:
        raw_length = sys.stdin.buffer.read(4)
        if len(raw_length) == 0:
            sys.exit(0)
        if len(raw_length) != 4:
            raise ValueError("Incomplete native message header")
        message_length = struct.unpack("@I", raw_length)[0]
        if message_length > MAX_NATIVE_MESSAGE_BYTES:
            raise ValueError("Native message exceeds size limit")
        payload = sys.stdin.buffer.read(message_length)
        if len(payload) != message_length:
            raise ValueError("Incomplete native message payload")
        message = json.loads(payload.decode("utf-8"))
        return message if isinstance(message, dict) else {}
    except Exception:
        sys.exit(0)


def send_response(response_dict):
    try:
        response_json = json.dumps(response_dict).encode("utf-8")
        sys.stdout.buffer.write(struct.pack("@I", len(response_json)))
        sys.stdout.buffer.write(response_json)
        sys.stdout.buffer.flush()
    except Exception:
        pass
