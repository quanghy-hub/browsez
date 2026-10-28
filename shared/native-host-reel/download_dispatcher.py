import os

from download_options import (
    normalize_format_value,
    parse_int_option,
    parse_languages,
    resolve_save_dir,
    sanitize_filename,
    strip_media_extension,
    unique_output_basename,
)
from cookie_jar import remove_cookie_file
from runtime import (
    ARIA2C_BIN,
    GALLERYDL_BIN,
    SPOTDL_BIN,
    SUBLIMINAL_BIN,
    YTDLP_BIN,
    log_event,
    native_env,
    resolve_executable,
)
from terminal_commands import build_shell_command, open_terminal_command
from url_tools import is_facebook_reels_listing


def run_download(message, url, downloader, cookie_file=""):
    """Opens the download in Terminal. The job owns cookie_file and removes it
    when it ends; it is removed here when no job starts."""
    request = build_download_request(message, url, downloader)
    request["cookie_file"] = cookie_file
    handler = {
        "aria2c": run_aria2c,
        "spotdl": run_spotdl,
        "subliminal": run_subliminal,
        "gallery-dl": run_gallerydl,
    }.get(downloader, run_ytdlp)
    terminal_res = handler(request)
    if terminal_res["status"] == "error":
        remove_cookie_file(cookie_file)
        terminal_res["cookies_refreshed"] = bool(cookie_file)
        return terminal_res
    return {
        "status": "success",
        "url": url,
        "downloader": downloader,
        "format": request["format_val"],
        "save_dir": request["save_dir"],
        "cookies_refreshed": bool(cookie_file),
    }


def cookie_args(option, request):
    return [option, request["cookie_file"]] if request.get("cookie_file") else []


def open_job(binary, args, request, label):
    command = build_shell_command(binary, args, request["save_dir"])
    cleanup = [request["cookie_file"]] if request.get("cookie_file") else []
    return open_terminal_command(command, label, cleanup_paths=cleanup)


def build_download_request(message, url, downloader):
    return {
        "url": url,
        "downloader": downloader,
        "format_val": normalize_format_value(message.get("format_value", "best")),
        "save_dir": resolve_save_dir(message.get("save_dir", "Downloads")),
        "source_platform": message.get("source_platform", ""),
        "page_title": strip_media_extension(sanitize_filename(message.get("page_title", ""))),
        "item_limit": parse_int_option(message.get("item_limit"), 0, 0, 9999),
        "thread_count": parse_int_option(message.get("thread_count"), 8, 1, 64),
        "subtitle_languages": parse_languages(message.get("subtitle_languages", "vi,en")),
    }


def run_aria2c(request):
    aria2c_bin = require_executable(ARIA2C_BIN, "aria2c not found in /opt/homebrew/bin or PATH")
    if isinstance(aria2c_bin, dict):
        return aria2c_bin
    threads = min(request["thread_count"], 32)
    args = [
        "--continue=true", "--allow-overwrite=false", "--auto-file-renaming=true",
        "--file-allocation=none", "--summary-interval=5", "-d", request["save_dir"],
        "-x", str(threads), "-s", str(threads), "-j", str(threads), request["url"],
    ]
    log_event(f"aria2c download request: threads={threads}")
    return open_job(aria2c_bin, args, request, "aria2c")


def run_spotdl(request):
    spotdl_bin = require_executable(SPOTDL_BIN, "spotdl not found in ~/.local/bin or PATH")
    if isinstance(spotdl_bin, dict):
        return spotdl_bin
    args = [
        "download", request["url"], "--threads", str(request["thread_count"]),
        *cookie_args("--cookie-file", request),
        "--output", os.path.join(request["save_dir"], "{artists} - {title}.{output-ext}"),
    ]
    log_event(f"spotdl download request: threads={request['thread_count']}")
    return open_job(spotdl_bin, args, request, "spotdl")


def run_subliminal(request):
    subliminal_bin = require_executable(SUBLIMINAL_BIN, "subliminal not found in ~/.local/bin or PATH")
    if isinstance(subliminal_bin, dict):
        return subliminal_bin
    args = ["download"]
    for language in request["subtitle_languages"]:
        args.extend(["-l", language])
    args.extend(["-w", str(min(request["thread_count"], 50)), "-d", request["save_dir"], request["url"]])
    langs = ",".join(request["subtitle_languages"])
    log_msg = f"subliminal subtitle request: languages={langs} workers={request['thread_count']}"
    log_event(log_msg)
    return open_job(subliminal_bin, args, request, "subliminal")


def run_gallerydl(request):
    if is_facebook_reels_listing(request["url"]):
        return {
            "status": "error",
            "message": "gallery-dl does not support Facebook reels listings. Open single reel with yt-dlp.",
        }
    gallerydl_bin = require_executable(GALLERYDL_BIN, "gallery-dl not found in /opt/homebrew/bin or PATH")
    if isinstance(gallerydl_bin, dict):
        return gallerydl_bin
    args = [*cookie_args("--cookies", request), "--no-input", "-D", request["save_dir"]]
    if request["item_limit"] > 0:
        args.extend(["--range", f"1-{request['item_limit']}", "--post-range", f"1-{request['item_limit']}"])
    args.extend(["--", request["url"]])
    log_event(f"gallery-dl download request: limit={request['item_limit']} threads=not-supported")
    return open_job(gallerydl_bin, args, request, "gallery-dl")


def run_ytdlp(request):
    ytdlp_bin = require_executable(YTDLP_BIN, "yt-dlp not found in /opt/homebrew/bin or PATH")
    if isinstance(ytdlp_bin, dict):
        return ytdlp_bin
    output_template = "%(title).160B [%(id)s] %(epoch)s.%(ext)s"
    if request["page_title"]:
        output_template = f"{unique_output_basename(request['save_dir'], request['page_title'])}.%(ext)s"
    args = build_ytdlp_args(request, output_template)
    log_msg = (
        f"yt-dlp download request: format={request['format_val']} "
        f"limit={request['item_limit']} threads={request['thread_count']}"
    )
    log_event(log_msg)
    return open_job(ytdlp_bin, args, request, "yt-dlp")


def build_ytdlp_args(request, output_template):
    args = [
        "--retries", "10", "--fragment-retries", "10", "--retry-sleep", "2",
        "-N", str(request["thread_count"]), *cookie_args("--cookies", request),
        "--embed-thumbnail", "--add-metadata", "--convert-thumbnails", "jpg",
    ]
    if request["format_val"] in ("audio_mp3", "ba/b"):
        args.extend(["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"])
    else:
        args.extend(["-f", request["format_val"], "--merge-output-format", "mp4"])
    args.extend(["--no-overwrites", "-o", output_template])
    if request["item_limit"] > 0:
        args.extend(["--max-downloads", str(request["item_limit"]), "--playlist-items", f"1-{request['item_limit']}"])
    args.extend(["--", request["url"]])
    return args


def require_executable(path, message):
    executable = resolve_executable(path)
    return executable or {"status": "error", "message": message}
