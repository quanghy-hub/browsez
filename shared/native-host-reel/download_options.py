import os
import re

from runtime import DEFAULT_SAVE_DIR_LABEL, SAVE_DIRS

# C0/C1 control characters (incl. TAB/CR/LF/DEL); never let them reach a
# file name or a shell command line.
CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")
FORMAT_PRESETS = {"best", "audio_mp3", "ba/b"}
HEIGHT_FORMAT_RE = re.compile(r"bv\*\[height<=(\d{3,4})\]\+ba/b\[height<=\1\]")


def parse_int_option(value, default, minimum, maximum):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, number))


def parse_languages(value):
    raw = str(value or "vi,en")
    languages = []
    for item in re.split(r"[,\s]+", raw):
        item = item.strip()
        if re.fullmatch(r"[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?", item):
            languages.append(item)
    return languages or ["vi", "en"]


def strip_control_chars(value):
    return CONTROL_CHARS_RE.sub(" ", str(value or ""))


def sanitize_filename(name):
    if not name:
        return ""
    name = strip_control_chars(name)
    name = re.sub(r'[\\/:*?"<>|]+', " ", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return name[:160]


def strip_media_extension(name):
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
    basename = basename or "Video"
    if not output_exists(save_dir, basename):
        return basename
    for index in range(2, 10000):
        candidate = f"{basename} {index}"
        if not output_exists(save_dir, candidate):
            return candidate
    return f"{basename} {os.getpid()}"


def resolve_save_dir(label):
    """Maps a fixed UI label to a directory. Arbitrary paths are never accepted:
    a page that can drive the download UI must not choose where files land."""
    save_dir = SAVE_DIRS.get(label) or SAVE_DIRS[DEFAULT_SAVE_DIR_LABEL]
    os.makedirs(save_dir, exist_ok=True)
    return save_dir


def normalize_format_value(value):
    """Accepts only the format selectors the UI itself produces."""
    value = str(value or "best")
    if value in FORMAT_PRESETS or HEIGHT_FORMAT_RE.fullmatch(value):
        return value
    return "best"
