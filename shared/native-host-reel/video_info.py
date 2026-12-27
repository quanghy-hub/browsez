import json
import os
import subprocess

from runtime import CACHE_DIR, YTDLP_BIN, YTDLP_COMMON_ARGS, log_event, native_env, resolve_executable
from url_tools import is_tiktok_url, normalize_optional_url

YTDLP_INFO_TIMEOUT_SECONDS = 60
MAX_YTDLP_OUTPUT_BYTES = 2 * 1024 * 1024
MAX_OUTPUT_BYTES = MAX_YTDLP_OUTPUT_BYTES
MAX_ERROR_TEXT_BYTES = 8 * 1024


def _bound_text(text, limit=MAX_YTDLP_OUTPUT_BYTES):
    if text is None:
        return ""
    if isinstance(text, bytes):
        return text[:limit].decode("utf-8", errors="replace")
    return str(text)[:limit]


def sanitize_error_message(text, cookie_file=""):
    """Strip home/cookie paths and cap length of a yt-dlp error string."""
    cleaned = _bound_text(text, MAX_ERROR_TEXT_BYTES)
    secrets = []
    for candidate in (cookie_file, CACHE_DIR, os.path.expanduser("~/.cache/reel"), os.path.expanduser("~")):
        if candidate and candidate not in secrets:
            secrets.append(str(candidate))
    home = os.path.expanduser("~")
    for secret in sorted(secrets, key=len, reverse=True):
        replacement = "~" if secret == home else "[redacted]"
        cleaned = cleaned.replace(secret, replacement)
    return cleaned[:MAX_ERROR_TEXT_BYTES]


def pick_thumbnail(info):
    thumbnail = info.get("thumbnail", "")
    if thumbnail:
        return thumbnail

    thumbnails = info.get("thumbnails", [])
    if not isinstance(thumbnails, list):
        return ""

    candidates = [item for item in thumbnails if isinstance(item, dict) and item.get("url")]
    if not candidates:
        return ""

    def thumbnail_score(item):
        width = item.get("width") or 0
        height = item.get("height") or 0
        preference = item.get("preference") or 0
        return (width * height, preference)

    return sorted(candidates, key=thumbnail_score, reverse=True)[0].get("url", "")


def build_info_response(info, effective_url):
    title = info.get("title", "Unknown Video")
    duration = format_duration(info.get("duration", 0))
    resolutions = build_resolutions(info.get("formats", []))
    return {
        "status": "success",
        "title": title,
        "thumbnail": pick_thumbnail(info),
        "duration": duration,
        "resolutions": resolutions,
        "effective_url": effective_url,
    }


def format_duration(duration_sec):
    if not duration_sec:
        return "Unknown"
    minutes = int(duration_sec // 60)
    seconds = int(duration_sec % 60)
    return f"{minutes:02d}:{seconds:02d}"


def build_resolutions(formats):
    if not isinstance(formats, list):
        formats = []
    heights = {item.get("height") for item in formats if isinstance(item, dict) and item.get("height")}
    resolutions = []
    add_resolution(resolutions, heights, 2160, "4K Ultra HD (2160p)", "bv*[height<=2160]+ba/b[height<=2160]")
    add_resolution(resolutions, heights, 1440, "2K Quad HD (1440p)", "bv*[height<=1440]+ba/b[height<=1440]", 2160)
    add_resolution(resolutions, heights, 1080, "Full HD (1080p)", "bv*[height<=1080]+ba/b[height<=1080]", 1440)
    add_resolution(resolutions, heights, 720, "HD (720p)", "bv*[height<=720]+ba/b[height<=720]", 1080)
    add_resolution(resolutions, heights, 480, "SD (480p)", "bv*[height<=480]+ba/b[height<=480]", 720)
    add_resolution(resolutions, heights, 360, "LD (360p)", "bv*[height<=360]+ba/b[height<=360]", 480)
    if not resolutions:
        resolutions.append({"label": "Best Quality (Default)", "value": "best"})
    resolutions.append({"label": "Audio MP3", "value": "audio_mp3"})
    return resolutions


def add_resolution(resolutions, heights, threshold, label, value, upper_bound=None):
    match = any(height >= threshold and (upper_bound is None or height < upper_bound) for height in heights)
    if threshold in heights or match:
        resolutions.append({"label": label, "value": value})


def run_ytdlp_info(url, cookie_file="", extra_args=None):
    ytdlp_bin = resolve_executable(YTDLP_BIN)
    if not ytdlp_bin:
        raise FileNotFoundError("yt-dlp not found in /opt/homebrew/bin or PATH")
    cmd = [
        ytdlp_bin,
        *YTDLP_COMMON_ARGS,
        *(["--cookies", cookie_file] if cookie_file else []),
        "--skip-download",
        "--no-playlist",
        "--playlist-items", "1",
        "--socket-timeout", "20",
        "--dump-json",
        *(extra_args or []),
        "--",
        url,
    ]
    log_event("running yt-dlp metadata request")
    res = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        check=True,
        env=native_env(),
        timeout=YTDLP_INFO_TIMEOUT_SECONDS,
    )
    # Bound retained output: huge metadata/error text must not balloon
    # memory or leak into responses/logs (sanitized at the boundary).
    return parse_first_json_line(_bound_text(getattr(res, "stdout", "")))


def parse_first_json_line(output):
    """Playlist/channel URLs print one JSON object per entry; use the first."""
    for line in _bound_text(output).splitlines():
        line = line.strip()
        if line.startswith("{"):
            return json.loads(line)
    raise ValueError("yt-dlp returned no metadata")


def get_video_info(url, fallback_url="", cookie_file=""):
    fallback_url = normalize_optional_url(fallback_url)
    if is_tiktok_url(url) and fallback_url:
        response = try_fallback_first(fallback_url, cookie_file)
        if response:
            return response

    try:
        info = run_ytdlp_info(url, cookie_file)
        return build_info_response(info, url)
    except subprocess.CalledProcessError as error:
        return handle_info_error(error, fallback_url, cookie_file, referer=url)
    except subprocess.TimeoutExpired:
        log_event("yt-dlp metadata request timed out")
        return {"status": "error", "kind": "ytdlp", "message": "yt-dlp timed out while reading video info"}
    except Exception as error:
        log_event(f"get_video_info error: {sanitize_error_message(error, cookie_file)}")
        return {"status": "error", "message": sanitize_error_message(error, cookie_file)}


def try_fallback_first(fallback_url, cookie_file=""):
    try:
        log_event("trying TikTok media fallback first")
        info = run_ytdlp_info(fallback_url, cookie_file)
        return build_info_response(info, fallback_url)
    except subprocess.CalledProcessError as error:
        log_event(f"TikTok media fallback failed with code {error.returncode}")
        return None
    except (subprocess.TimeoutExpired, ValueError):
        log_event("TikTok media fallback timed out or returned no metadata")
        return None


def handle_info_error(error, fallback_url, cookie_file="", referer=""):
    error_msg = command_error(error, cookie_file=cookie_file)
    log_event(f"yt-dlp failed with code {error.returncode}")
    if fallback_url:
        try:
            log_event("trying media fallback after metadata failure")
            extra = ["--referer", referer] if referer and referer != fallback_url else None
            info = run_ytdlp_info(fallback_url, cookie_file, extra_args=extra)
            return build_info_response(info, fallback_url)
        except subprocess.CalledProcessError as fallback_error:
            log_event(f"media fallback failed with code {fallback_error.returncode}")
        except (subprocess.TimeoutExpired, ValueError):
            log_event("media fallback timed out or returned no metadata")
    return {"status": "error", "kind": "ytdlp", "message": f"yt-dlp failed: {error_msg}"}


def command_error(error, cookie_file=""):
    raw = getattr(error, "stderr", None) or getattr(error, "stdout", None) or str(error)
    return sanitize_error_message(raw, cookie_file=cookie_file)
