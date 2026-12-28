#!/usr/bin/env python3
"""Detached worker that runs one download job (with optional auto-fallback).

Reads its private 0600 spec file, executes each engine candidate without a
shell or Terminal window, parses live progress into the job JSON state, and
deletes the temporary cookie file when done.
"""
import json
import os
import re
import select
import signal
import subprocess
import sys
import time

from cookie_jar import export_cookies, remove_cookie_file
from download_dispatcher import LAZY_COOKIE_FILE
from job_manager import (
    DEST_LINE_RE,
    YTDLP_ALREADY_RE,
    clean_destination_title,
    job_paths,
    read_job_state,
    remove_quietly,
    validate_job_id,
    write_job_state,
    write_job_state_if_current,
)
from runtime import native_env

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
YTDLP_PROGRESS_RE = re.compile(
    r"\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?([^\s]+)(?:.*?at\s+([^\s]+))?(?:.*?ETA\s+([^\s]+))?",
    re.IGNORECASE,
)
PERCENT_RE = re.compile(r"(\d{1,3}(?:\.\d+)?)%")
SPEED_RE = re.compile(r"(\d+(?:\.\d+)?\s*(?:Ki?B|Mi?B|Gi?B|KB|MB|GB|B)/s)", re.IGNORECASE)
ETA_RE = re.compile(r"(?:ETA[:\s]+)([0-9:]+|Unknown)", re.IGNORECASE)
HTML_HINT_RE = re.compile(r"text/html|unsupported protocol|<!doctype html|<html", re.IGNORECASE)
CDL_ZERO_DL_RE = re.compile(r"Downloaded:\s*0\s+files", re.IGNORECASE)
CDL_ERROR_RE = re.compile(r"(?:Failed:\s*[1-9]\d*\s+files|HLS Seg Error:\s*[1-9]\d*)", re.IGNORECASE)
MAX_LOG_FILE_BYTES = 5 * 1024 * 1024
MAX_JOB_LOG_BYTES = MAX_LOG_FILE_BYTES
LOG_CAP_BYTES = MAX_LOG_FILE_BYTES


def did_cyberdrop_fail_silently(engine, tail_text):
    if engine != "cyberdrop-dl" or not tail_text:
        return False
    return bool(CDL_ZERO_DL_RE.search(tail_text) and CDL_ERROR_RE.search(tail_text))

_STATE = {"stop_requested": False, "child_pid": None, "child_pgid": None, "run_id": ""}


def _run_is_current(job_id, run_id):
    """False once a newer run (resume/engine switch) owns the job state.

    States written before run ids existed have no run_id; treat those as
    current so an upgrade cannot orphan a running job.
    """
    if not run_id:
        return True
    current = read_job_state(job_id)
    if current is None:
        # Missing state while a run_id is set means the job was removed (or
        # superseded): this runner is no longer current and must not
        # resurrect the job by writing state again.
        return False
    return str(current.get("run_id", "")) in ("", run_id)


def _save_state(job_id, state):
    # Atomic in job_manager: run_id re-verified and manager-owned
    # stop/pause fields merged under the job lock, in the same critical
    # section as the replace, so a stale runner cannot clobber a new run
    # or a stop_job write in the check-then-write window.
    try:
        return bool(write_job_state_if_current(job_id, state))
    except Exception:
        if not _run_is_current(job_id, state.get("run_id", "")):
            return False
        write_job_state(job_id, state)
        return True


def strip_ansi(text):
    return ANSI_RE.sub("", text or "")


def parse_destination_title(line):
    clean = strip_ansi(line).strip()
    if not clean:
        return ""
    match = DEST_LINE_RE.match(clean) or YTDLP_ALREADY_RE.match(clean)
    if not match:
        return ""
    return clean_destination_title(match.group(1))


def parse_progress(line):
    clean = strip_ansi(line).strip()
    if not clean:
        return None
    match = YTDLP_PROGRESS_RE.search(clean)
    if match:
        pct = min(100.0, max(0.0, float(match.group(1))))
        return {
            "progress": pct,
            "size": match.group(2) or "",
            "speed": match.group(3) or "",
            "eta": match.group(4) or "",
        }
    pct_match = PERCENT_RE.search(clean)
    if pct_match:
        pct = float(pct_match.group(1))
        if 0.0 <= pct <= 100.0:
            speed_match = SPEED_RE.search(clean)
            eta_match = ETA_RE.search(clean)
            return {
                "progress": pct,
                "size": "",
                "speed": speed_match.group(1).replace(" ", "") if speed_match else "",
                "eta": eta_match.group(1) if eta_match else "",
            }
    return None


def should_fallback(engine, returncode, tail_text, remaining_count, stop_requested):
    # No fallback when stopped, on success, or when no other candidate
    # remains (including a missing-binary launch failure with nothing left
    # to try). Otherwise any failure -- gopeed HTML hints included -- falls
    # through to the next pre-validated candidate.
    if stop_requested or returncode == 0 or remaining_count <= 0:
        return False
    return True


def _kill_child_group(pid, sig=signal.SIGTERM, pgid=None):
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 1:
        return
    # Children are started with start_new_session=True, so the leader's
    # pid is its pgid while it lives. Callers capture and verify that
    # pgid (getpgid(pid) == pid) BEFORE the leader is reaped and pass it
    # in: the captured pgid stays valid for surviving grandchildren
    # even after getpgid(leader) starts failing, and killpg on it can
    # never hit a recycled pid's unrelated group. With no captured pgid
    # we re-verify against a still-live leader, and if the leader is
    # already gone we skip signalling entirely rather than bare-kill a
    # pid that may have been recycled.
    if isinstance(pgid, int) and not isinstance(pgid, bool) and pgid > 1:
        try:
            os.killpg(pgid, sig)
        except OSError:
            pass
        return
    try:
        current_pgid = os.getpgid(pid)
    except OSError:
        return
    if current_pgid == pid:
        try:
            os.killpg(pid, sig)
        except OSError:
            pass
        return
    try:
        os.kill(pid, sig)
    except OSError:
        pass


def _handle_sigterm(_signum, _frame):
    _STATE["stop_requested"] = True
    _kill_child_group(_STATE.get("child_pid"), signal.SIGTERM, pgid=_STATE.get("child_pgid"))


def _append_log(log_file, text):
    if not text:
        return
    try:
        try:
            size = os.fstat(log_file.fileno()).st_size
        except (OSError, ValueError, AttributeError):
            size = 0
        if size >= MAX_LOG_FILE_BYTES:
            return
        remaining = MAX_LOG_FILE_BYTES - size
        encoded = text.encode("utf-8", errors="replace")
        if len(encoded) > remaining:
            text = encoded[:remaining].decode("utf-8", errors="ignore")
            if not text:
                return
        log_file.write(text)
        log_file.flush()
    except OSError:
        pass


def _is_stop_requested(job_id):
    if _STATE["stop_requested"]:
        return True
    current = read_job_state(job_id)
    if not current:
        # State deleted underneath us (remove_job): stop instead of letting
        # the attempt loop resurrect the job.
        _STATE["stop_requested"] = True
        return True
    run_id = _STATE.get("run_id", "")
    if run_id and str(current.get("run_id", "")) not in ("", run_id):
        # Superseded by a newer run: stop and leave its state alone.
        _STATE["stop_requested"] = True
        return True
    if current.get("stop_requested"):
        _STATE["stop_requested"] = True
        return True
    return False


def _materialize_lazy_cookies(candidate, cookie_urls):
    """Resolve a LAZY_COOKIE_FILE placeholder baked into candidate args.

    Exports browser cookies only now, when a cookie-reading candidate
    is actually about to run; replaces the placeholder (dropping the
    --cookies pair entirely when no export is available). Returns the
    exported path ("" when none) so the caller can own its cleanup.
    """
    args = candidate.get("args") or []
    if LAZY_COOKIE_FILE not in args:
        return ""
    exported = export_cookies(cookie_urls or [])
    resolved = []
    index = 0
    while index < len(args):
        if args[index] == "--cookies" and index + 1 < len(args) and args[index + 1] == LAZY_COOKIE_FILE:
            if exported:
                resolved.extend(["--cookies", exported])
            index += 2
            continue
        if args[index] == LAZY_COOKIE_FILE:
            if exported:
                resolved.append(exported)
            index += 1
            continue
        resolved.append(args[index])
        index += 1
    candidate["args"] = resolved
    return exported


def _run_attempt(job_id, state, candidate, save_dir, log_file):
    cmd = [candidate["binary"], *candidate["args"]]
    engine = candidate["engine"]
    _append_log(log_file, f"\n[Reel] >>> Running {engine}\n")
    state["engine"] = engine
    if not state.get("pause_requested"):
        state["speed"] = ""
        state["eta"] = ""
    _save_state(job_id, state)

    env = native_env()
    env["PYTHONUNBUFFERED"] = "1"
    proc = subprocess.Popen(
        cmd,
        cwd=save_dir or None,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        env=env,
    )
    _STATE["child_pid"] = proc.pid
    try:
        captured_pgid = os.getpgid(proc.pid)
    except OSError:
        captured_pgid = None
    child_pgid = captured_pgid if captured_pgid == proc.pid else None
    _STATE["child_pgid"] = child_pgid
    state["child_pid"] = proc.pid
    _save_state(job_id, state)

    tail_chunks = []
    # Cyberdrop silent-failure markers are tracked across the whole run
    # in a rolling window (markers may be >4KB back or split across
    # reads); the retained tail alone is not sufficient evidence.
    cdl_scan = ""
    cdl_zero_seen = False
    cdl_error_seen = False
    pending = ""
    last_flush = time.time()
    fd = proc.stdout.fileno()
    stop_since = None
    kill_sent = False
    try:
        while True:
            # Poll with a short timeout so a grandchild holding the pipe
            # open after the child exits cannot hang this loop forever,
            # and a stop request is noticed promptly even with no output.
            try:
                ready, _, _ = select.select([fd], [], [], 0.5)
            except (OSError, ValueError):
                ready = [fd]
            if not ready:
                if proc.poll() is not None:
                    break
                if _is_stop_requested(job_id):
                    _handle_sigterm(signal.SIGTERM, None)
                    if stop_since is None:
                        stop_since = time.monotonic()
                    elif not kill_sent and time.monotonic() - stop_since >= 1.0:
                        _kill_child_group(proc.pid, signal.SIGKILL, pgid=child_pgid)
                        kill_sent = True
                continue
            try:
                chunk = os.read(fd, 4096)
            except OSError:
                break
            if not chunk:
                break
            decoded = strip_ansi(chunk.decode("utf-8", errors="replace")).replace("\r", "\n")
            _append_log(log_file, decoded)
            tail_chunks.append(decoded)
            if sum(len(item) for item in tail_chunks) > 65536:
                tail_chunks = tail_chunks[-8:]
            cdl_scan = (cdl_scan + decoded)[-8192:]
            cdl_zero_seen = cdl_zero_seen or bool(CDL_ZERO_DL_RE.search(cdl_scan))
            cdl_error_seen = cdl_error_seen or bool(CDL_ERROR_RE.search(cdl_scan))

            pending += decoded
            lines = pending.split("\n")
            pending = lines.pop()
            dirty = False
            for line in lines:
                dest_title = parse_destination_title(line)
                if dest_title and not state.get("title"):
                    state["title"] = dest_title
                    dirty = True
                parsed = parse_progress(line)
                if parsed:
                    state["progress"] = parsed["progress"]
                    if parsed.get("size"):
                        state["size"] = parsed["size"]
                    state["speed"] = parsed["speed"]
                    state["eta"] = parsed["eta"]
                    dirty = True
            if dirty and (time.time() - last_flush >= 0.25):
                _save_state(job_id, state)
                last_flush = time.time()
            if _is_stop_requested(job_id):
                _handle_sigterm(signal.SIGTERM, None)
                if stop_since is None:
                    stop_since = time.monotonic()
                elif not kill_sent and time.monotonic() - stop_since >= 1.0:
                    _kill_child_group(proc.pid, signal.SIGKILL, pgid=child_pgid)
                    kill_sent = True
    except BaseException:
        # Interrupt/error: never leave the child's process group behind.
        _kill_child_group(proc.pid, signal.SIGTERM, pgid=child_pgid)
        _kill_child_group(proc.pid, signal.SIGKILL, pgid=child_pgid)
        raise
    finally:
        try:
            if proc.stdout is not None:
                proc.stdout.close()
        except OSError:
            pass

    if pending:
        dest_title = parse_destination_title(pending)
        if dest_title and not state.get("title"):
            state["title"] = dest_title
        parsed = parse_progress(pending)
        if parsed:
            state["progress"] = parsed["progress"]
            state["speed"] = parsed["speed"]
            state["eta"] = parsed["eta"]

    # Child exited (or closed the pipe): sweep the process group so a
    # grandchild still holding the pipe/writing (e.g. ffmpeg) cannot
    # outlive the job, then reap with a bound instead of hanging.
    try:
        returncode = proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        _kill_child_group(proc.pid, signal.SIGKILL, pgid=child_pgid)
        returncode = proc.wait()
    _kill_child_group(proc.pid, signal.SIGTERM, pgid=child_pgid)
    time.sleep(0.05)
    _kill_child_group(proc.pid, signal.SIGKILL, pgid=child_pgid)
    _STATE["child_pid"] = None
    _STATE["child_pgid"] = None
    state["child_pid"] = None
    tail_text = "".join(tail_chunks)[-65536:]
    if cdl_zero_seen and cdl_error_seen:
        # Represent markers seen earlier in the run (outside the tail)
        # so did_cyberdrop_fail_silently() sees the full-run evidence.
        tail_text += "\nDownloaded: 0 files\nFailed: 1 files\n"
    return returncode, tail_text


_RUNNER_LOCK_FD = None


def _acquire_runner_lock(job_id, timeout=5.0):
    """One live runner per job, held for the whole run.

    Closes the pid==None window (state predates Popen) that a
    pid-based wait cannot see: a second runner spawned in that window
    blocks briefly, then either proceeds after a superseded runner
    exits (releasing the lock) or gives up if the holder is a genuine
    concurrent run of the same job.
    """
    global _RUNNER_LOCK_FD
    try:
        import fcntl
    except ImportError:
        return True
    _, spec_path, _ = job_paths(job_id)
    lock_path = os.path.join(os.path.dirname(spec_path), f"{job_id}.runner.lock")
    try:
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    except OSError:
        return True  # best-effort: never block a job on lock setup
    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            _RUNNER_LOCK_FD = fd
            return True
        except OSError:
            if time.monotonic() >= deadline:
                os.close(fd)
                return False
            time.sleep(0.05)


def _release_runner_lock():
    global _RUNNER_LOCK_FD
    if _RUNNER_LOCK_FD is not None:
        try:
            os.close(_RUNNER_LOCK_FD)
        except OSError:
            pass
        _RUNNER_LOCK_FD = None


def run_job(job_id, expected_run_id=""):
    safe_id = validate_job_id(job_id)
    if not safe_id:
        return 1
    if not _acquire_runner_lock(safe_id):
        return 1
    try:
        return _run_job_inner(safe_id, expected_run_id)
    finally:
        _release_runner_lock()


def _run_job_inner(job_id, expected_run_id=""):
    safe_id = validate_job_id(job_id)
    if not safe_id:
        return 1
    signal.signal(signal.SIGTERM, _handle_sigterm)
    _STATE["stop_requested"] = False
    _STATE["child_pid"] = None
    _STATE["child_pgid"] = None

    _, spec_path, log_path = job_paths(safe_id)
    try:
        spec_file = open(spec_path, encoding="utf-8")
    except OSError:
        return 1
    try:
        try:
            spec_stat = os.fstat(spec_file.fileno())
        except OSError:
            spec_stat = None
        try:
            spec = json.load(spec_file)
        except (ValueError, json.JSONDecodeError):
            return 1
    finally:
        spec_file.close()
    if not isinstance(spec, dict):
        return 1

    run_id = str(spec.get("run_id") or "")
    if expected_run_id and run_id != expected_run_id:
        # The spec file now belongs to a newer run of this job; leave its
        # spec, state and cookie file to that run.
        return 1
    _STATE["run_id"] = run_id
    current = read_job_state(safe_id)
    if current and run_id and str(current.get("run_id", "")) not in ("", run_id):
        # A newer run already owns the job state (and the spec/cookie
        # files on disk may now belong to it): touch nothing.
        return 1
    if current is None and run_id:
        # Removed/superseded before this runner got going; do not unlink
        # the spec (a newer run or remove_job owns it) or resurrect state.
        return 1
    # TOCTOU guard: only unlink the spec if the path still holds the exact
    # file (same inode) with the same run_id that we just read. A resume
    # writes a fresh spec via atomic replace, which changes the inode.
    try:
        now_stat = os.stat(spec_path)
        same_file = (
            spec_stat is not None
            and (now_stat.st_ino, now_stat.st_dev) == (spec_stat.st_ino, spec_stat.st_dev)
        )
    except OSError:
        same_file = False
    if same_file:
        try:
            with open(spec_path, encoding="utf-8") as check_file:
                check_spec = json.load(check_file)
            if isinstance(check_spec, dict) and str(check_spec.get("run_id") or "") == run_id:
                remove_quietly(spec_path)
        except (OSError, ValueError, json.JSONDecodeError):
            pass

    cookie_file = spec.get("cookie_file", "")
    state = current or {"job_id": safe_id, "created_at": time.time()}
    state["run_id"] = run_id
    state["runner_pid"] = os.getpid()
    state["status"] = "running"
    # Preserve attempts history on resume/switch (the manager already
    # cleared it when a reset was requested); only repair corrupt values.
    if not isinstance(state.get("attempts"), list):
        state["attempts"] = []
    _save_state(safe_id, state)

    engines = spec.get("engines") or []
    save_dir = spec.get("save_dir") or None
    final_status = "failed"
    final_error = ""

    try:
        with open(log_path, "a", encoding="utf-8", errors="replace") as log_file:
            for index, candidate in enumerate(engines):
                if _is_stop_requested(safe_id):
                    final_status = "stopped"
                    break
                engine = candidate["engine"]
                # Lazy cookies: export only when this candidate actually
                # runs (a succeeding cookie-less primary never triggers
                # a browser-cookie extraction).
                exported = _materialize_lazy_cookies(candidate, spec.get("cookie_urls"))
                if exported:
                    cookie_file = exported
                try:
                    code, tail_text = _run_attempt(safe_id, state, candidate, save_dir, log_file)
                except OSError as error:
                    code, tail_text = -1, str(error)
                    _append_log(log_file, f"[Reel] Failed to launch {engine}: {error}\n")

                state["attempts"].append({"engine": engine, "code": code})
                if index > 0:
                    state["fallback_used"] = True
                if _is_stop_requested(safe_id):
                    latest = read_job_state(safe_id) or {}
                    final_status = "paused" if latest.get("pause_requested") else "stopped"
                    if _run_is_current(safe_id, run_id):
                        word = "Paused" if final_status == "paused" else "Stopped"
                        _append_log(log_file, f"[Reel] {word} {engine}\n")
                    break
                if code == 0 and did_cyberdrop_fail_silently(engine, tail_text):
                    code = 1
                    final_error = "cyberdrop-dl downloaded 0 files (check log)"
                    _append_log(log_file, f"[Reel] Detected silent failure: {final_error}\n")
                if code == 0:
                    final_status = "done"
                    state["progress"] = 100.0
                    _append_log(log_file, f"[Reel] Completed via {engine}\n")
                    break

                final_error = final_error or f"{engine} exited {code}"
                remaining = len(engines) - index - 1
                if not should_fallback(engine, code, tail_text, remaining, _STATE["stop_requested"]):
                    _append_log(log_file, f"[Reel] Failed ({final_error})\n")
                    break
                next_engine = engines[index + 1]["engine"]
                _append_log(log_file, f"[Reel] {engine} failed (exit {code}); falling back to {next_engine}\n")
    finally:
        remove_cookie_file(cookie_file)
        if _run_is_current(safe_id, run_id):
            state["status"] = final_status
            state["error"] = "" if final_status in ("done", "stopped", "paused") else final_error
            state["speed"] = ""
            state["eta"] = ""
            state["child_pid"] = None
            state["finished_at"] = time.time()
            _save_state(safe_id, state)

    return 0 if final_status == "done" else 1


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(1)
    sys.exit(run_job(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else ""))
