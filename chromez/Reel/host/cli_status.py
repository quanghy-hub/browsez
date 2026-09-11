import os
import subprocess

from runtime import CLI_SPECS, native_env, resolve_executable


def first_output_line(text):
    for line in (text or "").splitlines():
        line = line.strip()
        if line:
            return line
    return ""


def check_cli_status():
    tools = {}
    for name, (path, version_args) in CLI_SPECS.items():
        executable = resolve_executable(path)
        if not executable:
            tools[name] = missing_tool(path)
            continue
        tools[name] = run_version_check(executable, version_args)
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
        res = subprocess.run(
            [executable, *version_args],
            capture_output=True,
            text=True,
            timeout=8,
            env=native_env(),
        )
        output = first_output_line(res.stdout) or first_output_line(res.stderr)
        return {
            "available": res.returncode == 0,
            "path": executable,
            "version": output,
            "error": "" if res.returncode == 0 else (output or f"exited {res.returncode}"),
        }
    except Exception as error:
        return {
            "available": False,
            "path": executable,
            "version": "",
            "error": str(error),
        }
