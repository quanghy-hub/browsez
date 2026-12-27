import os
import subprocess
import time

from cookie_jar import copy_cookie_file, remove_cookie_file
from runtime import MPV_BIN, native_env, resolve_executable

MPV_STARTUP_GRACE_SECONDS = 1.2


def play_url(url, fallback_url="", cookie_file="", cookies_refreshed=False):
    mpv_bin = resolve_executable(MPV_BIN)
    if not mpv_bin:
        return {"status": "error", "message": "mpv not found in /opt/homebrew/bin or PATH"}

    first_attempt = launch_mpv(mpv_bin, url, cookie_file)
    if first_attempt["status"] == "success":
        return {
            "status": "success",
            "url": url,
            "cookies_refreshed": cookies_refreshed,
            "used_fallback": False,
        }

    if fallback_url and fallback_url != url:
        fallback_attempt = launch_mpv(mpv_bin, fallback_url, cookie_file)
        if fallback_attempt["status"] == "success":
            return {
                "status": "success",
                "url": fallback_url,
                "cookies_refreshed": cookies_refreshed,
                "used_fallback": True,
            }

    return first_attempt


def launch_mpv(mpv_bin, url, cookie_file=""):
    # Each mpv gets its own copy of the cookie file and removes it on exit:
    # its yt-dlp hook reads the file while it plays. Copying itself can
    # fail (e.g. OSError), so it lives inside the try and any failure
    # becomes a structured error instead of propagating to the caller.
    own_cookie_file = ""
    try:
        own_cookie_file = copy_cookie_file(cookie_file)
        process = subprocess.Popen(
            build_mpv_command(mpv_bin, url, own_cookie_file),
            env=native_env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except Exception as error:
        remove_cookie_file(own_cookie_file)
        return {"status": "error", "message": f"Failed to run mpv: {error}"}
    try:
        time.sleep(MPV_STARTUP_GRACE_SECONDS)
        if process.poll() is None:
            return {"status": "success"}
        return {"status": "error", "message": f"mpv exited immediately with status {process.returncode}"}
    except Exception as error:
        remove_cookie_file(own_cookie_file)
        return {"status": "error", "message": f"Failed to run mpv: {error}"} 


def build_mpv_command(mpv_bin, url, cookie_file=""):
    args = build_mpv_args(mpv_bin, url, cookie_file)
    if not cookie_file:
        return args
    # sh waits for mpv, then the EXIT trap removes the cookie file ($0).
    return ["/bin/sh", "-c", 'trap \'rm -f -- "$0"\' EXIT; "$@"', cookie_file, *args]


def build_mpv_args(mpv_bin, url, cookie_file=""):
    mpv_args = [
        mpv_bin,
        "--no-terminal",
        f"--config-dir={os.path.expanduser('~/.config/mpv')}",
    ]
    if cookie_file:
        mpv_args.append(f"--ytdl-raw-options-append=cookies={cookie_file}")
    mpv_args.extend(["--", url])
    return mpv_args
