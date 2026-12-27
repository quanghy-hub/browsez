import json
import os
import shutil
import stat
import struct
import sys
import tempfile
import time

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX fallback
    fcntl = None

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


def is_trusted_caller(argv=None, caller=None):
    """True only for the known Chromium/Firefox native-messaging callers.

    Kept advisory: unit tests import this module directly with a test
    harness argv, so nothing here may reject the process at import time.
    """
    resolved = caller if isinstance(caller, str) and caller else detect_caller(argv)
    return resolved in ("chromium", "firefox")

SAVE_DIRS = {
    "Downloads": os.path.expanduser("~/Downloads"),
    "Desktop": os.path.expanduser("~/Desktop"),
    "Reel": os.path.expanduser("~/Movies/Reel"),
}
DEFAULT_SAVE_DIR_LABEL = "Downloads"

YTDLP_BIN = "/opt/homebrew/bin/yt-dlp"
GALLERYDL_BIN = os.path.expanduser("~/.local/bin/gallery-dl")
CYBERDROPDL_BIN = os.path.expanduser("~/.local/bin/cyberdrop-dl")
GOPEED_BIN = "/opt/homebrew/bin/gopeed"
NM3U8DL_BIN = os.path.expanduser("~/.local/bin/N_m3u8DL-RE")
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

MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024
YTDLP_COMMON_ARGS = ["--retries", "10", "--fragment-retries", "10", "--retry-sleep", "2"]

CLI_SPECS = {
    "ytdlp": (YTDLP_BIN, ["--version"]),
    "gallery-dl": (GALLERYDL_BIN, ["--version"]),
    "cyberdrop-dl": (CYBERDROPDL_BIN, ["--version"]),
    "gopeed": (GOPEED_BIN, ["-h"]),
    "n-m3u8dl-re": (NM3U8DL_BIN, ["--version"]),
    "mpv": (MPV_BIN, ["--version"]),
}

URL_DOWNLOADERS = {"ytdlp", "gallery-dl", "cyberdrop-dl", "n-m3u8dl-re"}
DOWNLOADERS = URL_DOWNLOADERS | {"gopeed"}


def native_env():
    env = os.environ.copy()
    env["PATH"] = NATIVE_HOST_PATH
    return env


def resolve_executable(path):
    if os.path.exists(path) and os.access(path, os.X_OK):
        return path
    return shutil.which(os.path.basename(path), path=NATIVE_HOST_PATH) or ""


def _check_owner(info, path):
    if hasattr(os, "getuid") and info.st_uid != os.getuid():
        raise OSError(f"Refusing to use directory not owned by current user: {path}")


def ensure_private_dir(path):
    os.makedirs(path, mode=0o700, exist_ok=True)
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
        raise OSError(f"Refusing to use non-directory path: {path}")
    _check_owner(info, path)
    # fstat the opened directory (O_NOFOLLOW) to close the lstat->use race.
    fd = None
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        if os.path.islink(path):
            raise OSError(f"Refusing to use symlink path: {path}") from None
        fd = None
    if fd is not None:
        try:
            fd_info = os.fstat(fd)
            if stat.S_ISLNK(fd_info.st_mode) or not stat.S_ISDIR(fd_info.st_mode):
                raise OSError(f"Refusing to use non-directory path: {path}")
            _check_owner(fd_info, path)
            if stat.S_IMODE(fd_info.st_mode) != 0o700:
                if hasattr(os, "fchmod"):
                    os.fchmod(fd, 0o700)
                else:
                    os.chmod(path, 0o700)
        finally:
            os.close(fd)
    elif stat.S_IMODE(info.st_mode) != 0o700:
        os.chmod(path, 0o700)
    return path


def _write_stderr(context, error=None):
    """Reports an error on stderr only. Native messaging owns stdout, so
    diagnostics must never be written there."""
    try:
        detail = f" ({type(error).__name__})" if error is not None else ""
        sys.stderr.write(f"reel native host: {context} failed{detail}\n")
        sys.stderr.flush()
    except Exception:
        pass


def _report_error(context, error=None):
    try:
        suffix = f": {type(error).__name__}" if error is not None else ""
        log_event(f"{context} failed{suffix}")
    except Exception as report_error:
        _write_stderr(context, report_error)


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
    fd = None
    try:
        ensure_private_dir(LOG_DIR)
        flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
        text = str(message).rstrip()
        encoded = (text + "\n").encode("utf-8", errors="ignore")
        if len(encoded) > LOG_MAX_BYTES:
            encoded = encoded[:LOG_MAX_BYTES].decode("utf-8", errors="ignore").encode("utf-8", errors="ignore")
        fd = os.open(LOG_FILE, flags, 0o600)
        # Best-effort exclusive lock so rotation cannot race another writer;
        # proceed unlocked if fcntl/flock is unavailable or contended.
        if fcntl is not None:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except (OSError, BlockingIOError):
                pass
        try:
            info = os.fstat(fd)
            if info.st_size + len(encoded) > LOG_MAX_BYTES:
                os.ftruncate(fd, 0)
            os.write(fd, encoded)
        finally:
            if fcntl is not None:
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                except OSError:
                    pass
    except Exception as error:
        _write_stderr("log_event", error)
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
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
    except SystemExit:
        raise
    except Exception as error:
        _report_error("read_message", error)
        sys.exit(0)


def send_response(response_dict):
    try:
        response_json = json.dumps(response_dict).encode("utf-8")
        sys.stdout.buffer.write(struct.pack("@I", len(response_json)))
        sys.stdout.buffer.write(response_json)
        sys.stdout.buffer.flush()
    except Exception as error:
        # Never write diagnostics to stdout: it carries framed JSON only.
        _report_error("send_response", error)
