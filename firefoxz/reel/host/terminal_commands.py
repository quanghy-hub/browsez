import shlex
import subprocess

from runtime import NATIVE_HOST_PATH, log_event, native_env


def build_shell_command(binary, args, save_dir):
    path_prefix = f"export PATH={shlex.quote(NATIVE_HOST_PATH)}:$PATH"
    cd_cmd = f"cd {shlex.quote(save_dir)}"
    cmd = " ".join([shlex.quote(binary), *[shlex.quote(str(arg)) for arg in args]])
    return f"{path_prefix}; {cd_cmd} && {cmd}"


def applescript_string(value):
    return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


def open_terminal_command(command):
    err_echo = "echo '[Reel Error] Process failed with exit status: '$reel_exit_code"
    status_check = f"if [ $reel_exit_code -eq 0 ]; then exit 0; else echo; {err_echo}; fi"
    wrapped_command = f"{command}; reel_exit_code=$?; {status_check}"
    applescript = f'''
    tell application "Terminal"
        do script "{applescript_string(wrapped_command)}"
        activate
    end tell
    '''
    log_event("opening Terminal command")
    res = subprocess.run(["osascript", "-e", applescript], capture_output=True, text=True, env=native_env())
    if res.returncode == 0:
        return {"status": "success"}

    error_msg = res.stderr.strip() or res.stdout.strip() or f"osascript exited {res.returncode}"
    log_event(f"osascript failed with exit status {res.returncode}")
    return {"status": "error", "message": error_msg}


def stop_download_processes():
    patterns = ["gallery-dl", "yt-dlp", "aria2c", "subliminal", "spotdl"]
    stopped = []
    for pattern in patterns:
        res = subprocess.run(["pkill", "-f", pattern], capture_output=True, text=True, env=native_env())
        if res.returncode == 0:
            stopped.append(pattern)
    log_event("stop_downloads requested: " + (", ".join(stopped) if stopped else "no matching process"))
    return stopped
