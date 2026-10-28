import os
import re
import shlex
import signal
import subprocess
import uuid

import runtime
from runtime import NATIVE_HOST_PATH, ensure_private_dir, log_event, native_env, write_private_file

JOB_LABEL_RE = re.compile(r"[^A-Za-z0-9_-]+")


def build_shell_command(binary, args, save_dir):
    path_prefix = f"export PATH={shlex.quote(NATIVE_HOST_PATH)}:$PATH"
    cd_cmd = f"cd {shlex.quote(save_dir)}"
    cmd = " ".join([shlex.quote(binary), *[shlex.quote(str(arg)) for arg in args]])
    return f"{path_prefix}; {cd_cmd} && {cmd}"


def applescript_string(value):
    return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


def build_job_script(command, pid_file, cleanup_paths=()):
    """The download runs from a private script file instead of being typed into
    Terminal, so page-derived text never passes through the line editor (where
    control characters such as Ctrl-C/Ctrl-U would act as keystrokes).
    cleanup_paths (the job's cookie file) are removed with the PID file when
    the job ends, however it ends."""
    quoted_pid = shlex.quote(pid_file)
    removals = " ".join(shlex.quote(path) for path in (pid_file, *cleanup_paths))
    return "\n".join([
        "#!/bin/bash",
        'rm -f -- "$0"',
        f"echo $$ > {quoted_pid}",
        f"trap {shlex.quote(f'rm -f -- {removals}')} EXIT",
        command,
        "reel_exit_code=$?",
        'if [ "$reel_exit_code" -ne 0 ]; then echo; '
        'echo "[Reel Error] Process failed with exit status: $reel_exit_code"; fi',
        'exit "$reel_exit_code"',
        "",
    ])


def job_label(label):
    return JOB_LABEL_RE.sub("", str(label or "download"))[:32] or "download"


def open_terminal_command(command, label="download", cleanup_paths=()):
    jobs_dir = ensure_private_dir(runtime.JOBS_DIR)
    job_id = f"job-{job_label(label)}-{uuid.uuid4().hex[:12]}"
    script_path = os.path.join(jobs_dir, f"{job_id}.sh")
    pid_file = os.path.join(jobs_dir, f"{job_id}.pid")
    write_private_file(script_path, build_job_script(command, pid_file, cleanup_paths))

    # Only a quoted, host-generated path is typed into Terminal.
    terminal_line = f"/bin/bash {shlex.quote(script_path)} && exit"
    applescript = f'''
    tell application "Terminal"
        do script "{applescript_string(terminal_line)}"
        activate
    end tell
    '''
    log_event(f"opening Terminal job {job_id}")
    try:
        res = subprocess.run(
            ["osascript", "-e", applescript],
            capture_output=True,
            text=True,
            env=native_env(),
            timeout=30,
        )
    except subprocess.TimeoutExpired:
        remove_quietly(script_path)
        return {"status": "error", "message": "Timed out while opening Terminal"}
    if res.returncode == 0:
        return {"status": "success"}

    remove_quietly(script_path)
    error_msg = res.stderr.strip() or res.stdout.strip() or f"osascript exited {res.returncode}"
    log_event(f"osascript failed with exit status {res.returncode}")
    return {"status": "error", "message": error_msg}


def remove_quietly(path):
    try:
        os.unlink(path)
    except OSError:
        pass


def is_reel_job(pid, jobs_dir):
    """Guards against PID reuse: the process must still be one of our job scripts."""
    try:
        res = subprocess.run(
            ["ps", "-o", "command=", "-p", str(pid)],
            capture_output=True,
            text=True,
            env=native_env(),
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return res.returncode == 0 and jobs_dir in res.stdout


def terminate_job(pid):
    try:
        if os.getpgid(pid) == pid:
            os.killpg(pid, signal.SIGTERM)
        else:
            subprocess.run(["pkill", "-TERM", "-P", str(pid)], capture_output=True, env=native_env(), timeout=5)
            os.kill(pid, signal.SIGTERM)
        return True
    except (ProcessLookupError, PermissionError, subprocess.TimeoutExpired):
        return False


def stop_download_processes():
    """Stops only the download jobs this host started (tracked by PID file)."""
    jobs_dir = runtime.JOBS_DIR
    stopped = []
    try:
        names = sorted(os.listdir(jobs_dir))
    except OSError:
        names = []
    for name in names:
        if not name.endswith(".pid"):
            continue
        pid_path = os.path.join(jobs_dir, name)
        try:
            with open(pid_path, encoding="utf-8") as file:
                pid = int(file.read().strip())
        except (OSError, ValueError):
            remove_quietly(pid_path)
            continue
        if pid <= 1 or not is_reel_job(pid, jobs_dir) or not terminate_job(pid):
            remove_quietly(pid_path)
            continue
        label = name[len("job-"):].rsplit("-", 1)[0] if name.startswith("job-") else "download"
        if label not in stopped:
            stopped.append(label)
    log_event("stop_downloads requested: " + (", ".join(stopped) if stopped else "no matching process"))
    return stopped
