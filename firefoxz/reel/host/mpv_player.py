import os
import subprocess
import time

from runtime import COOKIE_FILE, MPV_BIN, native_env, resolve_executable

MPV_STARTUP_GRACE_SECONDS = 1.2


def play_url(url, fallback_url="", cookies_refreshed=False):
    mpv_bin = resolve_executable(MPV_BIN)
    if not mpv_bin:
        return {"status": "error", "message": "mpv not found in /opt/homebrew/bin or PATH"}

    first_attempt = launch_mpv(mpv_bin, url)
    if first_attempt["status"] == "success":
        return {
            "status": "success",
            "url": url,
            "cookies_refreshed": cookies_refreshed,
            "used_fallback": False,
        }

    if fallback_url and fallback_url != url:
        fallback_attempt = launch_mpv(mpv_bin, fallback_url)
        if fallback_attempt["status"] == "success":
            return {
                "status": "success",
                "url": fallback_url,
                "cookies_refreshed": cookies_refreshed,
                "used_fallback": True,
            }

    return first_attempt


def launch_mpv(mpv_bin, url):
    try:
        process = subprocess.Popen(
            build_mpv_args(mpv_bin, url),
            env=native_env(),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        time.sleep(MPV_STARTUP_GRACE_SECONDS)
        if process.poll() is None:
            return {"status": "success"}
        return {"status": "error", "message": f"mpv exited immediately with status {process.returncode}"}
    except Exception as error:
        return {"status": "error", "message": f"Failed to run mpv: {error}"}


def build_mpv_args(mpv_bin, url):
    mpv_args = [
        mpv_bin,
        "--no-terminal",
        f"--config-dir={os.path.expanduser('~/.config/mpv')}",
    ]
    if os.path.exists(COOKIE_FILE) and os.path.getsize(COOKIE_FILE) > 0:
        mpv_args.append(f"--ytdl-raw-options=cookies={COOKIE_FILE}")
    mpv_args.extend(["--", url])
    return mpv_args
