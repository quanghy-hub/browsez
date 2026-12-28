import json
import os
import signal
import subprocess
import threading

from runtime import CACHE_DIR, YTDLP_BIN, YTDLP_COMMON_ARGS, log_event, native_env, resolve_executable
from url_tools import is_tiktok_url, normalize_optional_url

# Must match GET_FORMATS_TIMEOUT_MS in apps/reel/background/native.js
# (300000ms): the JS budget is useless if the host kills yt-dlp sooner.
YTDLP_INFO_TIMEOUT_SECONDS = 300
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
    res = _run_bounded(cmd, timeout=YTDLP_INFO_TIMEOUT_SECONDS)
    return parse_first_json_line(_bound_text(getattr(res, "stdout", "")))


class _BoundedSink:
    """Drains a pipe keeping at most `limit` bytes; the rest is discarded
    as it arrives, so memory stays capped regardless of child output."""

    def __init__(self, limit):
        self.limit = max(0, int(limit))
        self.data = bytearray()

    def drain(self, stream):
        try:
            while True:
                chunk = stream.read(8192)
                if not chunk:
                    break
                room = self.limit - len(self.data)
                if room > 0:
                    self.data += chunk[:room]
        except (OSError, ValueError):
            pass
        finally:
            try:
                stream.close()
            except OSError:
                pass

    def text(self):
        return bytes(self.data).decode("utf-8", errors="replace")


def _run_bounded(cmd, timeout=YTDLP_INFO_TIMEOUT_SECONDS):
    """subprocess.run(check=True) equivalent with streaming-bounded capture.

    capture_output=True buffers unbounded output in memory first and
    _bound_text slices afterwards (OOM/hang on huge stdout or stderr,
    including the error path); here each pipe is drained by a thread
    into a capped sink and discarded beyond the cap.
    """
    stdout_sink = _BoundedSink(MAX_YTDLP_OUTPUT_BYTES)
    stderr_sink = _BoundedSink(64 * 1024)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=native_env(),
        start_new_session=True,
    )
    threads = [
        threading.Thread(target=stdout_sink.drain, args=(proc.stdout,), daemon=True),
        threading.Thread(target=stderr_sink.drain, args=(proc.stderr,), daemon=True),
    ]
    for thread in threads:
        thread.start()
    try:
        returncode = proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        # Kill the whole process group (start_new_session makes the
        # leader's pid its pgid) so grandchildren such as ffmpeg do not
        # survive holding the pipes; fall back to the leader alone.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            try:
                proc.kill()
            except OSError:
                pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        for thread in threads:
            thread.join(timeout=2)
        raise subprocess.TimeoutExpired(
            cmd, timeout, output=stdout_sink.text(), stderr=stderr_sink.text()
        ) from None
    for thread in threads:
        thread.join(timeout=5)
    stdout_text = stdout_sink.text()
    stderr_text = stderr_sink.text()
    if returncode != 0:
        raise subprocess.CalledProcessError(
            returncode, cmd, output=stdout_text, stderr=stderr_text
        )
    return subprocess.CompletedProcess(cmd, returncode, stdout=stdout_text, stderr=stderr_text)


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
