import os
import subprocess
from concurrent.futures import ThreadPoolExecutor

from runtime import CLI_SPECS, native_env, resolve_executable

TOOL_TIMEOUT_SECONDS = 5
CHECK_TIMEOUT_SECONDS = TOOL_TIMEOUT_SECONDS


def _sanitize_tool_text(text):
    if not isinstance(text, str):
        return ""
    cleaned = "".join(
        ch if (32 <= ord(ch) < 127 or ord(ch) >= 160) and ch != "\\" else " "
        for ch in text
    )
    # Collapse whitespace and bound the length shown in the UI.
    return " ".join(cleaned.split())[:200]


def first_output_line(text):
    if not isinstance(text, str):
        return ""
    for line in (text or "").splitlines():
        line = line.strip()
        if line:
            return _sanitize_tool_text(line)
    return ""


def _safe_error(error):
    """Maps raw exceptions to a generic, sanitized UI message."""
    if isinstance(error, subprocess.TimeoutExpired):
        return "version check timed out"
    if isinstance(error, OSError):
        return "could not run tool"
    return "version check failed"


def _check_tool(item):
    name, (path, version_args) = item
    executable = resolve_executable(path)
    if not executable:
        return name, missing_tool(path)
    return name, run_version_check(executable, version_args)


def check_cli_status():
    tools = {}
    items = list(CLI_SPECS.items())
    if not items:
        return {"status": "success", "tools": tools}
    try:
        with ThreadPoolExecutor(max_workers=min(len(items), 8)) as executor:
            futures = [executor.submit(_check_tool, item) for item in items]
            results = []
            for future in futures:
                try:
                    results.append(future.result())
                except Exception as error:
                    results.append((None, {
                        "available": False,
                        "path": "",
                        "version": "",
                        "error": _safe_error(error),
                    }))
    except Exception:
        # ThreadPoolExecutor itself unavailable: fall back to sequential,
        # still bounded by the per-tool timeout in run_version_check.
        results = []
        for item in items:
            try:
                results.append(_check_tool(item))
            except Exception as error:
                results.append((item[0], {
                    "available": False,
                    "path": "",
                    "version": "",
                    "error": _safe_error(error),
                }))
    by_name = {}
    for name, info in results:
        if name is not None:
            by_name[name] = info
    for name, (path, _args) in items:
        tools[name] = by_name.get(name) or {
            "available": False,
            "path": "",
            "version": "",
            "error": "version check failed",
        }
    return {"status": "success", "tools": tools}


def missing_tool(path):
    return {
        "available": False,
        "path": "",
        "version": "",
        "error": f"{os.path.basename(path)} not found in expected paths or PATH",
    }


def run_version_check(executable, version_args):
    try:
        args = [executable, *(version_args or [])] if isinstance(version_args, (list, tuple)) else [executable]
        res = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=5,
            env=native_env(),
        )
        output = first_output_line(res.stdout) or first_output_line(res.stderr)
        if res.returncode == 0 and output.startswith("Usage of "):
            # gopeed CLI has no --version flag; -h exits 0 when usable.
            output = "CLI ready"
        return {
            "available": res.returncode == 0,
            "path": executable,
            "version": output,
            "error": "" if res.returncode == 0 else (output or f"exited {res.returncode}"),
        }
    except subprocess.TimeoutExpired as error:
        return {
            "available": False,
            "path": executable,
            "version": "",
            "error": _safe_error(error),
        }
    except Exception as error:
        return {
            "available": False,
            "path": executable,
            "version": "",
            "error": _safe_error(error),
        }
