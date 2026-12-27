import math
import os
import re

from runtime import DEFAULT_SAVE_DIR_LABEL, SAVE_DIRS

# C0/C1 control characters (incl. TAB/CR/LF/DEL); never let them reach a
# file name or a shell command line.
CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")
FORMAT_PRESETS = {"best", "audio_mp3", "ba/b"}
HEIGHT_FORMAT_RE = re.compile(r"bv\*\[height<=(\d{3,4})\]\+ba/b\[height<=\1\]")

MAX_FILENAME_BYTES = 200


def _truncate_utf8_bytes(value, max_bytes=MAX_FILENAME_BYTES):
    """Truncates to at most max_bytes UTF-8 bytes without splitting a character."""
    if not isinstance(value, str):
        value = str(value or "")
    encoded = value.encode("utf-8", errors="ignore")
    if len(encoded) <= max_bytes:
        return value
    return encoded[:max_bytes].decode("utf-8", errors="ignore")


def truncate_utf8_bytes(value, max_bytes=MAX_FILENAME_BYTES):
    return _truncate_utf8_bytes(value, max_bytes)


def parse_int_option(value, default, minimum, maximum):
    if isinstance(value, bool):
        return default
    if isinstance(value, float) and not math.isfinite(value):
        return default
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return max(minimum, min(maximum, number))


def strip_control_chars(value):
    if isinstance(value, (list, dict, set, tuple)):
        return ""
    return CONTROL_CHARS_RE.sub(" ", str(value or ""))


def sanitize_filename(name):
    if not name or isinstance(name, (list, dict, set, tuple)):
        return ""
    name = strip_control_chars(name)
    # '%' is stripped too: a title interpolated into a yt-dlp output
    # template (f"{base}.%(ext)s") must not inject template fields like
    # %(title)s or traversal via %-expressions.
    name = re.sub(r'[\\/:*?"<>|%]+', " ", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    name = _truncate_utf8_bytes(name, MAX_FILENAME_BYTES).strip(" .")
    return name


def strip_media_extension(name):
    if not isinstance(name, str):
        return ""
    return re.sub(
        r"\.(mp4|m4v|mov|webm|mkv|mp3|m4a|aac|opus|flac|wav)$",
        "",
        name,
        flags=re.IGNORECASE,
    ).strip(" .")


def output_exists(save_dir, basename):
    extensions = ("mp4", "m4v", "mov", "webm", "mkv", "mp3", "m4a", "aac", "opus", "flac", "wav")
    return any(os.path.exists(os.path.join(save_dir, f"{basename}.{ext}")) for ext in extensions)


def unique_output_basename(save_dir, basename):
    if not isinstance(basename, str) or not basename:
        basename = "Video"
    basename = _truncate_utf8_bytes(basename, MAX_FILENAME_BYTES).strip(" .") or "Video"
    if not output_exists(save_dir, basename):
        return basename
    for index in range(2, 10000):
        suffix = f" {index}"
        room = MAX_FILENAME_BYTES - len(suffix.encode("utf-8"))
        candidate = (_truncate_utf8_bytes(basename, room).rstrip(" .") + suffix).strip(" .")
        if not output_exists(save_dir, candidate):
            return candidate
    suffix = f" {os.getpid()}"
    room = MAX_FILENAME_BYTES - len(suffix.encode("utf-8"))
    return _truncate_utf8_bytes(basename, room).rstrip(" .") + suffix


def resolve_save_dir(label):
    """Maps a fixed UI label to a directory. Arbitrary paths are never accepted:
    a page that can drive the download UI must not choose where files land."""
    if not isinstance(label, str) or label not in SAVE_DIRS:
        label = DEFAULT_SAVE_DIR_LABEL
    save_dir = SAVE_DIRS.get(label) or SAVE_DIRS[DEFAULT_SAVE_DIR_LABEL]
    os.makedirs(save_dir, exist_ok=True)
    return save_dir


def normalize_format_value(value):
    """Accepts only the format selectors the UI itself produces."""
    if not isinstance(value, str):
        return "best"
    value = value or "best"
    if value in FORMAT_PRESETS or HEIGHT_FORMAT_RE.fullmatch(value):
        return value
    return "best"
