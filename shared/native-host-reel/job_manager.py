"""Detached background download job state, listing, and process control.

All state lives in private per-user files (0700 dir, 0600 files) under
runtime.JOBS_DIR. Cookie file contents are never stored in job state or logs.
"""
import json
import math
import os
import re
import shlex
import signal
import subprocess
import sys
import time
import uuid

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX fallback
    fcntl = None

import runtime
from runtime import ensure_private_dir, log_event, native_env, write_private_file

JOB_ID_RE = re.compile(r"^job-[A-Za-z0-9_-]{1,64}$")
JOB_LABEL_RE = re.compile(r"[^A-Za-z0-9_-]+")
MAX_JOBS_LIST = 50
MAX_LOG_TAIL_BYTES = 10 * 1024
MAX_LOG_TAIL_LINES = 80
MAX_LOG_FILE_BYTES = 5 * 1024 * 1024
MAX_JOB_LOG_BYTES = MAX_LOG_FILE_BYTES
STOP_TERM_TIMEOUT_SECONDS = 0.6
STOP_KILL_TIMEOUT_SECONDS = 0.6
REMOVE_WAIT_TIMEOUT_SECONDS = 1.0
STOP_WAIT_TIMEOUT_SECONDS = 5.0
# Finished-job retention: terminal jobs older than this (or beyond the count
# cap) are pruned on list/create so logs/state cannot grow without bound.
FINISHED_JOB_TTL_SECONDS = 7 * 24 * 60 * 60
MAX_FINISHED_JOBS = 100
TERMINAL_STATUSES = {"done", "failed", "stopped"}


def _safe_float(value, default=0.0):
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return result if math.isfinite(result) else default
ACTIVE_STATUSES = {"queued", "running"}
DEST_LINE_RE = re.compile(
    r"(?:\[download\] Destination:\s+|\[Merger\] Merging formats into\s+\""
    r"|\[ExtractAudio\] Destination:\s+)(.+?)(?:\"|(?=\r?\n|$))",
    re.IGNORECASE,
)
YTDLP_ALREADY_RE = re.compile(r"^\[download\]\s+(.+?)\s+has already been downloaded", re.IGNORECASE)
TITLE_TEMP_EXT_RE = re.compile(r"\.f\d+\.(mp4|m4a|webm|mkv)$", re.IGNORECASE)
TITLE_MEDIA_EXT_RE = re.compile(r"\.(mp4|m4a|webm|mkv|mp3|opus|flac|wav)$", re.IGNORECASE)
TITLE_ID_SUFFIX_RE = re.compile(r"\s*\[[A-Za-z0-9_-]{6,}\](?:\s+\d{9,})?\s*$")


def clean_title_text(name):
    text = str(name or "").strip()
    if not text:
        return ""
    text = TITLE_TEMP_EXT_RE.sub("", text)
    text = TITLE_MEDIA_EXT_RE.sub("", text)
    text = TITLE_ID_SUFFIX_RE.sub("", text).strip()
    return text[:140]


def clean_destination_title(raw_path):
    return clean_title_text(os.path.basename(str(raw_path or "").strip().strip('"')))


def extract_clean_title_from_log(log_text):
    if not log_text:
        return ""
    matches = DEST_LINE_RE.findall(log_text)
    if not matches:
        return ""
    return clean_destination_title(matches[-1])


def new_job_id(label):
    safe = JOB_LABEL_RE.sub("", str(label or "download"))[:24] or "download"
    return f"job-{safe}-{uuid.uuid4().hex[:12]}"


def validate_job_id(job_id):
    text = str(job_id or "")
    return text if JOB_ID_RE.fullmatch(text) else ""


def job_paths(job_id):
    safe_id = validate_job_id(job_id)
    if not safe_id:
        raise ValueError("Invalid job_id")
    jobs_dir = ensure_private_dir(runtime.JOBS_DIR)
    return (
        os.path.join(jobs_dir, f"{safe_id}.json"),
        os.path.join(jobs_dir, f"{safe_id}.spec.json"),
        os.path.join(jobs_dir, f"{safe_id}.log"),
    )


def read_job_state(job_id):
    try:
        state_path, _, _ = job_paths(job_id)
        with open(state_path, encoding="utf-8") as file:
            data = json.load(file)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError, json.JSONDecodeError):
        return None


def _job_lock_path(job_id):
    state_path, _, _ = job_paths(job_id)
    return os.path.join(os.path.dirname(state_path), f"{validate_job_id(job_id)}.lock")


class _JobStateLock:
    """Exclusive cross-process lock serialising check-then-write of job state.

    The lock file is never replaced (unlike the state JSON, which is
    atomically renamed), so flock on it genuinely serialises the manager
    (host process) against detached runners. Best-effort where flock is
    unavailable: writers then proceed unlocked as before.
    """

    def __init__(self, job_id):
        self._path = _job_lock_path(job_id)
        self._fd = None

    def __enter__(self):
        if fcntl is not None:
            try:
                self._fd = os.open(self._path, os.O_CREAT | os.O_RDWR, 0o600)
                fcntl.flock(self._fd, fcntl.LOCK_EX)
            except OSError:
                if self._fd is not None:
                    os.close(self._fd)
                    self._fd = None
        return self

    def __exit__(self, *_exc):
        if self._fd is not None:
            try:
                fcntl.flock(self._fd, fcntl.LOCK_UN)
            except OSError:
                pass
            os.close(self._fd)
            self._fd = None
        return False


def _write_job_state_unlocked(job_id, state):
    state_path, _, _ = job_paths(job_id)
    state["updated_at"] = time.time()
    write_private_file(state_path, json.dumps(state, ensure_ascii=False))


def write_job_state(job_id, state):
    with _JobStateLock(job_id):
        _write_job_state_unlocked(job_id, state)


def write_job_state_if_current(job_id, state):
    """Runner state write: re-verify run_id and merge manager-owned fields
    under the state lock, atomically with the replace. Returns False (a
    no-op) when a newer run owns the job or the job is gone, so a stale
    runner can neither clobber the new run nor resurrect a removed job.
    stop_requested/pause_requested/status=paused|stopped written by
    stop_job() survive this write; a SIGKILLed runner therefore leaves
    stop intent on disk for the reconciler instead of a lost update.
    """
    with _JobStateLock(job_id):
        current = read_job_state(job_id)
        run_id = str(state.get("run_id", ""))
        if run_id:
            if current is None:
                return False
            if str(current.get("run_id", "")) not in ("", run_id):
                return False
        if current:
            # Manager-owned stop/pause intent is copied authoritatively,
            # including False: stop_job(pause=False) and the remove_job
            # tombstone clearing these fields must clear the runner's
            # in-memory copies too, not only survive when truthy.
            state["stop_requested"] = bool(current.get("stop_requested"))
            state["pause_requested"] = bool(current.get("pause_requested"))
            if current.get("deleted"):
                state["deleted"] = True
                state["stop_requested"] = True
                state["pause_requested"] = False
                # Never overwrite a manager deletion back to a runner
                # status: keep the manager's terminal status (or stopped
                # during the tombstone window, before stop_job lands).
                state["status"] = (
                    current["status"]
                    if current.get("status") in ("paused", "stopped")
                    else "stopped"
                )
                state["speed"] = ""
                state["eta"] = ""
            elif (current.get("stop_requested")
                    and current.get("status") in ("paused", "stopped")):
                state["status"] = current["status"]
                state["speed"] = current.get("speed", "")
                state["eta"] = current.get("eta", "")
        _write_job_state_unlocked(job_id, state)
        return True


def read_log_tail(log_path, max_bytes=MAX_LOG_TAIL_BYTES, max_lines=MAX_LOG_TAIL_LINES):
    if not log_path or not os.path.exists(log_path):
        return ""
    try:
        size = os.path.getsize(log_path)
        _budget = max(0, int(max_bytes)) if isinstance(max_bytes, (int, float)) else MAX_LOG_TAIL_BYTES
        # Read only the caller's budget from the end of the file. Reading
        # must never rewrite the log: the previous 1MB truncation raced
        # with runner appends and, fed by a 10KB list budget, shrank
        # runaway logs to 10KB on plain list_jobs. The runner already
        # caps appends at MAX_LOG_FILE_BYTES, so disk stays bounded
        # without this read path mutating the file.
        with open(log_path, "rb") as file:
            if size > _budget:
                file.seek(size - _budget)
            raw = file.read(_budget) if _budget else b""
        chunk = raw.decode("utf-8", errors="replace")
        lines = chunk.splitlines()
        return "\n".join(lines[-max_lines:]) if max_lines else ""
    except OSError:
        return ""


def is_pid_alive(pid):
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 1:
        return False
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        # Exists but owned by another user: alive, never treat as dead.
        return True
    except (ProcessLookupError, OSError):
        return False


def _job_runner_pid_status(pid, job_id):
    """Tri-state runner identity: True/False when ps confirms it, None
    when identity cannot be confirmed (ps error/timeout for a pid that
    is still alive). Callers that must not fail open use this directly;
    is_job_runner_pid keeps collapsing None to False."""
    if not is_pid_alive(pid):
        return False
    try:
        res = subprocess.run(
            ["ps", "-o", "command=", "-p", str(pid)],
            capture_output=True,
            text=True,
            env=native_env(),
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if res.returncode != 0 or not res.stdout:
        # No argv to check: unknown while the pid lives, a confirmed
        # stop only if it vanished between the two probes.
        return None if is_pid_alive(pid) else False
    try:
        tokens = shlex.split(res.stdout.strip())
    except ValueError:
        tokens = res.stdout.split()
    # Exact argv tokens only: a reused PID running some other job_runner.py
    # invocation (or a lookalike path/argument) must never match.
    has_script = any(token.rsplit("/", 1)[-1] == "job_runner.py" for token in tokens)
    return has_script and job_id in tokens


def is_job_runner_pid(pid, job_id):
    return _job_runner_pid_status(pid, job_id) is True


def reconcile_state(job_id, state):
    if state.get("status") not in ACTIVE_STATUSES:
        return state
    runner_pid = state.get("runner_pid")
    if isinstance(runner_pid, int) and is_job_runner_pid(runner_pid, job_id):
        return state
    # Grace window right after spawn. State is written with
    # runner_pid=None before Popen (and on resume created_at is the
    # original), so a pid-less job touched recently (created OR updated)
    # is still starting, never a runner that "exited".
    now = time.time()
    touched = max(
        _safe_float(state.get("created_at"), 0.0),
        _safe_float(state.get("updated_at"), 0.0),
    )
    if runner_pid is None and now - touched < 2.0:
        return state
    if now - touched < 2.0 and is_pid_alive(runner_pid):
        return state
    if state.get("pause_requested"):
        state["status"] = "paused"
    elif state.get("stop_requested"):
        state["status"] = "stopped"
    else:
        state["status"] = "failed"
    if not state.get("error") and state["status"] == "failed":
        state["error"] = "Background runner exited unexpectedly"
    state["progress"] = state.get("progress")
    state["speed"] = ""
    state["eta"] = ""
    state["finished_at"] = time.time()
    try:
        write_job_state(job_id, state)
    except OSError:
        pass
    return state


def public_job_view(job_id, state, include_log=True):
    _, _, log_path = job_paths(job_id)
    log_tail = read_log_tail(log_path) if include_log else ""
    title = state.get("title", "")
    if not title and log_tail:
        title = extract_clean_title_from_log(log_tail)
    elif title:
        title = clean_title_text(title)
    view = {
        "job_id": job_id,
        "url": state.get("url", ""),
        "page_url": state.get("page_url", ""),
        "title": title,
        "status": state.get("status", "failed"),
        "engine": state.get("engine", ""),
        "requested_engine": state.get("requested_engine", ""),
        "attempts": state.get("attempts", []),
        "fallback_used": bool(state.get("fallback_used")),
        "progress": state.get("progress"),
        "size": state.get("size", ""),
        "speed": state.get("speed", ""),
        "eta": state.get("eta", ""),
        "save_dir": state.get("save_dir", ""),
        "save_dir_label": state.get("save_dir_label", "Downloads"),
        "format_val": state.get("format_val", "best"),
        "output_template": state.get("output_template", ""),
        "item_limit": state.get("item_limit", 0),
        "thread_count": state.get("thread_count", 8),
        "error": state.get("error", ""),
        "created_at": _safe_float(state.get("created_at"), 0.0),
        "updated_at": _safe_float(state.get("updated_at"), 0.0),
        "finished_at": state.get("finished_at"),
    }
    if include_log:
        view["log_tail"] = log_tail
    return view


def start_background_job(spec, existing_job_id="", reset_progress=False):
    primary = spec["engines"][0]
    safe_existing = validate_job_id(existing_job_id) if existing_job_id else ""
    job_id = safe_existing or new_job_id(primary["engine"])
    _, spec_path, log_path = job_paths(job_id)
    now = time.time()
    previous = read_job_state(job_id) if safe_existing else None
    if previous and not wait_for_job_runner_stopped(job_id):
        # Never spawn a second runner on the same job/save-dir/output
        # template: two yt-dlp --continue writers corrupt one .part file.
        # The caller must stop the old runner first (retry/switch paths
        # do); refuse rather than race it.
        return {
            "status": "error",
            "job_id": job_id,
            "message": "Previous runner is still stopping; try again in a moment",
        }
    if not safe_existing:
        _prune_finished_jobs()
    # Every start/resume/switch is a new run. The old runner (if it is still
    # shutting down) checks this id before writing state or log, so it can
    # never overwrite the state of the run that replaced it.
    run_id = uuid.uuid4().hex
    spec = dict(spec, run_id=run_id)
    if previous:
        state = previous
        state["run_id"] = run_id
        state["status"] = "running"
        state["engine"] = primary["engine"]
        state["requested_engine"] = spec.get("requested_engine", primary["engine"])
        state["error"] = ""
        state["speed"] = ""
        state["eta"] = ""
        state["stop_requested"] = False
        state["pause_requested"] = False
        state["runner_pid"] = None
        state["child_pid"] = None
        state["finished_at"] = None
        if reset_progress:
            state["progress"] = None
            state["size"] = ""
            state["attempts"] = []
            state["fallback_used"] = False
            state["output_template"] = spec.get("output_template", "")
            log_header = f"\n[Reel] Switching to {primary['engine']}...\n"
        else:
            if spec.get("output_template"):
                state["output_template"] = spec["output_template"]
            log_header = f"\n[Reel] Resuming {primary['engine']}...\n"
        log_mode = "a"
    else:
        state = {
            "job_id": job_id,
            "url": spec.get("url", ""),
            "page_url": spec.get("page_url", ""),
            "title": spec.get("title", ""),
            "status": "running",
            "run_id": run_id,
            "engine": primary["engine"],
            "requested_engine": spec.get("requested_engine", primary["engine"]),
            "attempts": [],
            "fallback_used": False,
            "progress": None,
            "size": "",
            "speed": "",
            "eta": "",
            "save_dir": spec.get("save_dir", ""),
            "save_dir_label": spec.get("save_dir_label", "Downloads"),
            "format_val": spec.get("format_val", "best"),
            "output_template": spec.get("output_template", ""),
            "item_limit": spec.get("item_limit", 0),
            "thread_count": spec.get("thread_count", 8),
            "error": "",
            "stop_requested": False,
            "runner_pid": None,
            "child_pid": None,
            "created_at": now,
            "updated_at": now,
            "finished_at": None,
        }
        log_mode = "w"
        log_header = f"[Reel] Starting {primary['engine']} for {spec.get('url', '')}\n"
    write_private_file(spec_path, json.dumps(spec, ensure_ascii=False))
    write_job_state(job_id, state)
    if log_mode == "w":
        write_private_file(log_path, log_header)
    else:
        try:
            with open(log_path, "a", encoding="utf-8", errors="replace") as lf:
                lf.write(log_header)
        except OSError:
            pass

    runner_script = os.path.join(runtime.BASE_DIR, "job_runner.py")
    try:
        proc = subprocess.Popen(
            [sys.executable, runner_script, job_id, run_id],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            close_fds=True,
            env=native_env(),
        )
    except OSError as error:
        remove_quietly(spec_path)
        state["status"] = "failed"
        state["error"] = str(error)
        state["finished_at"] = time.time()
        write_job_state(job_id, state)
        return {"status": "error", "message": f"Failed to start background job: {error}"}

    state["runner_pid"] = proc.pid
    write_job_state(job_id, state)
    log_event(f"started background job {job_id} ({primary['engine']})")
    return {"status": "success", "job_id": job_id, "job": public_job_view(job_id, state, include_log=False)}


def _iter_job_entries():
    """(created_at, mtime, job_id, state) for every job, sorted newest-first.

    Reads only the small state JSONs (never logs) so callers can sort and
    slice before doing any expensive or log-reading work.
    """
    try:
        jobs_dir = ensure_private_dir(runtime.JOBS_DIR)
        names = os.listdir(jobs_dir)
    except OSError:
        return []
    entries = []
    for name in names:
        if not name.endswith(".json") or name.endswith(".spec.json"):
            continue
        job_id = validate_job_id(name[:-5])
        if not job_id:
            continue
        try:
            mtime = os.stat(os.path.join(jobs_dir, name)).st_mtime
        except OSError:
            mtime = 0.0
        state = read_job_state(job_id)
        if not state:
            continue
        created = state.get("created_at")
        created_at = _safe_float(created, mtime) if created is not None else mtime
        # _safe_float falls back to mtime for corrupt/non-numeric values.
        if created is not None and _safe_float(created, None) is None:
            created_at = mtime
        entries.append((created_at, mtime, job_id, state))
    entries.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return entries


def _iter_all_job_ids():
    return [job_id for _created, _mtime, job_id, _state in _iter_job_entries()]


def list_jobs():
    entries = _iter_job_entries()
    pruned = _prune_finished_jobs(entries)
    if pruned:
        entries = [entry for entry in entries if entry[2] not in pruned]
    items = []
    # Only the newest MAX_JOBS_LIST jobs pay reconcile/log costs.
    for _created, _mtime, job_id, state in entries[:MAX_JOBS_LIST]:
        state = reconcile_state(job_id, state)
        items.append(public_job_view(job_id, state, include_log=True))
    return {"status": "success", "jobs": items}


def signal_process_group(pid, sig=signal.SIGTERM):
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 1:
        return False
    try:
        pgid = os.getpgid(pid)
    except PermissionError:
        return False
    except OSError:
        # No process group to verify against; a bare signal is the fallback.
        try:
            os.kill(pid, sig)
            return True
        except (ProcessLookupError, PermissionError, OSError):
            return False
    try:
        # Only a group leader (pgid == pid, e.g. start_new_session) may be
        # signalled as a group; anything else gets a single-process signal
        # so a recycled PID can never take an unrelated group down with it.
        if pgid == pid:
            os.killpg(pid, sig)
        else:
            os.kill(pid, sig)
        return True
    except (ProcessLookupError, PermissionError, OSError):
        return False


def _is_zombie_pid(pid):
    # kill(pid, 0) succeeds for a zombie; ps state tells the truth without
    # reaping a process some caller may still own a Popen handle for.
    try:
        res = subprocess.run(
            ["ps", "-o", "state=", "-p", str(pid)],
            capture_output=True,
            text=True,
            env=native_env(),
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return res.returncode == 0 and res.stdout.strip().startswith("Z")


def _pid_still_running(pid):
    return is_pid_alive(pid) and not _is_zombie_pid(pid)


def wait_for_job_runner_stopped(job_id, timeout=STOP_WAIT_TIMEOUT_SECONDS):
    """True once no identity-verified runner / live child pid remains.

    A missing state (removed/cleared) counts as stopped. Pids are
    re-read each poll because a dying runner rewrites state as it exits.
    Fail closed: "cannot confirm stopped" (ps timeout/error for a live
    pid, or the pre-Popen runner_pid=None window of a freshly touched
    active job) counts as NOT stopped, so the caller refuses to spawn
    a replacement runner instead of racing the old one.
    """
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        state = read_job_state(job_id)
        if not state:
            return True
        runner_pid = state.get("runner_pid")
        child_pid = state.get("child_pid")
        runner_alive = False
        runner_unknown = False
        if isinstance(runner_pid, int) and not isinstance(runner_pid, bool):
            runner_status = _job_runner_pid_status(runner_pid, job_id)
            runner_alive = runner_status is True
            runner_unknown = runner_status is None
        elif runner_pid is None:
            # State is written with runner_pid=None before Popen. While
            # the job is still active and recently touched (the same
            # 2s grace reconcile_state uses) a runner may be starting
            # that we cannot yet see: unconfirmed, not stopped. Older
            # or non-active pid-less jobs have no runner coming.
            touched = max(
                _safe_float(state.get("created_at"), 0.0),
                _safe_float(state.get("updated_at"), 0.0),
            )
            if state.get("status") in ACTIVE_STATUSES and time.time() - touched < 2.0:
                runner_unknown = True
        child_alive = (
            isinstance(child_pid, int) and not isinstance(child_pid, bool)
            and _pid_still_running(child_pid)
        )
        if not runner_alive and not child_alive and not runner_unknown:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.05)


def _remove_job_files(job_id):
    for path in job_paths(job_id):
        remove_quietly(path)
    # Deliberately leave {job}.lock / {job}.runner.lock behind: those
    # files are never replaced (see _JobStateLock), and unlinking one
    # while a holder flocks it would let a second writer create+flock a
    # fresh inode and enter the critical section concurrently. The
    # small lock files are harmless leftovers; a future same-id job
    # reuses the same inode/synchronisation domain.


def _prune_finished_jobs(entries=None):
    """Remove terminal jobs past the TTL / beyond the count cap.

    Paused jobs are resumable and never pruned. Returns removed job ids.
    """
    if entries is None:
        entries = _iter_job_entries()
    now = time.time()
    terminal = []  # (finished_at, job_id), oldest first
    for created_at, mtime, job_id, state in entries:
        if state.get("status") not in TERMINAL_STATUSES:
            continue
        finished = _safe_float(state.get("finished_at"), 0.0)
        if not finished:
            finished = _safe_float(state.get("updated_at"), 0.0) or mtime or created_at
        terminal.append((finished, job_id))
    terminal.sort()
    doomed = {job_id for finished, job_id in terminal if now - finished > FINISHED_JOB_TTL_SECONDS}
    if len(terminal) > MAX_FINISHED_JOBS:
        doomed.update(job_id for _finished, job_id in terminal[:len(terminal) - MAX_FINISHED_JOBS])
    for job_id in doomed:
        _remove_job_files(job_id)
    return doomed


def _wait_for_pids_dead(pids, timeout):
    deadline = time.monotonic() + max(0.0, timeout)
    remaining = [pid for pid in pids if _pid_still_running(pid)]
    while remaining and time.monotonic() < deadline:
        time.sleep(0.05)
        remaining = [pid for pid in remaining if _pid_still_running(pid)]
    return remaining


def _signal_runner(pid, job_id, sig):
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 1:
        return False
    if not is_job_runner_pid(pid, job_id):
        return False
    return signal_process_group(pid, sig)


def stop_job(job_id, pause=True):
    safe_id = validate_job_id(job_id)
    if not safe_id:
        return {"status": "error", "message": "Invalid job_id"}
    state = read_job_state(safe_id)
    if not state:
        return {"status": "error", "message": "Job not found"}
    if state.get("status") not in ACTIVE_STATUSES:
        return {"status": "success", "stopped": False, "job": public_job_view(safe_id, state)}

    target_status = "paused" if pause else "stopped"
    state["stop_requested"] = True
    state["pause_requested"] = bool(pause)
    state["status"] = target_status
    state["speed"] = ""
    state["eta"] = ""
    write_job_state(safe_id, state)

    child_pid = state.get("child_pid")
    runner_pid = state.get("runner_pid")
    signalled_pids = []
    signalled = False
    if isinstance(child_pid, int) and not isinstance(child_pid, bool) and is_pid_alive(child_pid):
        if signal_process_group(child_pid, signal.SIGTERM):
            signalled = True
            signalled_pids.append(child_pid)
    if isinstance(runner_pid, int) and not isinstance(runner_pid, bool) and is_pid_alive(runner_pid):
        if _signal_runner(runner_pid, safe_id, signal.SIGTERM):
            signalled = True
            if runner_pid not in signalled_pids:
                signalled_pids.append(runner_pid)
    # Briefly wait for SIGTERM to take effect, then escalate to SIGKILL.
    remaining = _wait_for_pids_dead(signalled_pids, STOP_TERM_TIMEOUT_SECONDS)
    if remaining:
        for pid in list(remaining):
            if pid == runner_pid and isinstance(runner_pid, int):
                _signal_runner(runner_pid, safe_id, signal.SIGKILL)
            elif pid == child_pid and isinstance(child_pid, int):
                signal_process_group(child_pid, signal.SIGKILL)
            else:
                signal_process_group(pid, signal.SIGKILL)
        remaining = _wait_for_pids_dead(remaining, STOP_KILL_TIMEOUT_SECONDS)
    stopped = not remaining and (signalled or not signalled_pids)
    log_event(
        f"stop_job requested: {safe_id} status={target_status} "
        f"signalled={signalled} stopped={stopped}"
    )
    result = {
        "status": "success",
        "stopped": stopped,
        "job": public_job_view(safe_id, state),
    }
    if not stopped:
        result["pending"] = True
        result["message"] = "Stop requested; process is still shutting down"
    return result


def stop_all_jobs():
    stopped = []
    # Every job, not only the newest page list_jobs() returns.
    for _created, _mtime, job_id, state in _iter_job_entries():
        state = reconcile_state(job_id, state)
        if state.get("status") in ACTIVE_STATUSES:
            stop_job(job_id)
            label = state.get("engine") or "download"
            if label not in stopped:
                stopped.append(label)
    return stopped


def remove_job(job_id):
    safe_id = validate_job_id(job_id)
    if not safe_id:
        return {"status": "error", "message": "Invalid job_id"}
    state = read_job_state(safe_id)
    if state and state.get("status") in ACTIVE_STATUSES:
        runner_pid = state.get("runner_pid")
        child_pid = state.get("child_pid")
        # Tombstone first: a runner that wakes up after the files are gone
        # sees stop_requested/deleted (or no state at all) and must not
        # resurrect this job.
        state["deleted"] = True
        state["stop_requested"] = True
        state["pause_requested"] = False
        try:
            write_job_state(safe_id, state)
        except OSError:
            pass
        stop_job(safe_id, pause=False)
        # Briefly wait for the runner (identity-verified) to exit before
        # unlinking, so it cannot rewrite state/log after removal.
        deadline = time.monotonic() + REMOVE_WAIT_TIMEOUT_SECONDS
        wait_pids = [
            pid for pid in (child_pid, runner_pid)
            if isinstance(pid, int) and not isinstance(pid, bool)
        ]
        while wait_pids and time.monotonic() < deadline:
            alive_runner = any(
                isinstance(pid, int) and is_job_runner_pid(pid, safe_id)
                for pid in wait_pids
            )
            alive_child = any(_pid_still_running(pid) for pid in wait_pids)
            if not alive_runner and not alive_child:
                break
            time.sleep(0.05)
    _remove_job_files(safe_id)
    return {"status": "success", "job_id": safe_id}


def clear_finished_jobs():
    removed = 0
    # Every job, not only the newest page list_jobs() returns.
    for _created, _mtime, job_id, state in _iter_job_entries():
        state = reconcile_state(job_id, state)
        if state.get("status") not in ACTIVE_STATUSES:
            _remove_job_files(job_id)
            removed += 1
    return {"status": "success", "removed": removed}


def remove_quietly(path):
    try:
        os.unlink(path)
    except OSError:
        pass
