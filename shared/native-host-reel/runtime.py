import json
import os
import shutil
import stat
import struct
import sys
import tempfile
import time

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# Private, per-user state lives outside the extension tree so it can never be
# packaged into an .xpi/.zip (cookies.txt used to sit in the extension root).
CACHE_DIR = os.path.expanduser("~/.cache/reel")
LOG_DIR = os.path.expanduser("~/Library/Logs/Reel")
LOG_FILE = os.path.join(LOG_DIR, "native-host.log")
LOG_MAX_BYTES = 512 * 1024
JOBS_DIR = os.path.join(CACHE_DIR, "jobs")


def detect_caller(argv=None):
    """Chromium passes the caller origin as argv[1]; Firefox passes the app
    manifest path and the extension id as argv[1] and argv[2]."""
    argv = sys.argv if argv is None else argv
    origin = argv[1] if len(argv) > 1 else ""
    if origin.startswith("chrome-extension://"):
        return "chromium"
    if len(argv) > 2 and argv[2]:
        return "firefox"
    return "unknown"


CALLER = detect_caller()
COOKIE_FILE = os.path.join(CACHE_DIR, f"cookies-{CALLER}.txt")

SAVE_DIRS = {
    "Downloads": os.path.expanduser("~/Downloads"),
    "Desktop": os.path.expanduser("~/Desktop"),
    "Reel": os.path.expanduser("~/Movies/Reel"),
}
DEFAULT_SAVE_DIR_LABEL = "Downloads"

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


def ensure_private_dir(path):
    os.makedirs(path, mode=0o700, exist_ok=True)
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
        raise OSError(f"Refusing to use non-directory path: {path}")
    if stat.S_IMODE(info.st_mode) != 0o700:
        os.chmod(path, 0o700)
    return path


def write_private_file(path, text):
    """Atomically writes text to path with 0600 permissions from creation."""
    directory = os.path.dirname(path)
    ensure_private_dir(directory)
    fd, temp_path = tempfile.mkstemp(dir=directory, prefix=".tmp-", suffix=".txt")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            file.write(text)
        os.replace(temp_path, path)
    except BaseException:
        try:
            os.unlink(temp_path)
        except OSError:
            pass
        raise


def remove_sqlite_copy(path):
    """Removes a temporary SQLite copy together with its -wal/-shm sidecars."""
    if not path:
        return
    for candidate in (path, f"{path}-wal", f"{path}-shm", f"{path}-journal"):
        try:
            os.unlink(candidate)
        except FileNotFoundError:
            pass
        except OSError:
            pass


def cleanup_stale_temp_files(directory=CACHE_DIR, max_age_seconds=600):
    """Deletes orphaned temp DB copies/sidecars left behind by crashed runs."""
    try:
        now = time.time()
        for name in os.listdir(directory):
            if not name.startswith("tmp"):
                continue
            if not any(marker in name for marker in (".sqlite", ".db")):
                continue
            path = os.path.join(directory, name)
            try:
                if now - os.lstat(path).st_mtime > max_age_seconds:
                    os.unlink(path)
            except OSError:
                pass
    except OSError:
        pass


def log_event(message):
    try:
        ensure_private_dir(LOG_DIR)
        flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
        try:
            if os.lstat(LOG_FILE).st_size > LOG_MAX_BYTES:
                flags |= os.O_TRUNC
        except FileNotFoundError:
            pass
        fd = os.open(LOG_FILE, flags, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as file:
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
