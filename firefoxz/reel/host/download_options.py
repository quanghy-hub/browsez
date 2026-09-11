import os
import re

from runtime import BASE_DIR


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


def sanitize_filename(name):
    if not name:
        return ""
    name = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", name)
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
    home = os.path.expanduser("~")
    if label == "Downloads":
        return os.path.join(home, "Downloads")
    if label == "Desktop":
        return os.path.join(home, "Desktop")
    if label == "Reel":
        return os.path.dirname(BASE_DIR)
    return label if os.path.exists(label) else os.path.join(home, "Downloads")
