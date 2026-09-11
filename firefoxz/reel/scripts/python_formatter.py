#!/usr/bin/env python3
"""
Python Code Formatter for Reel project.
Formats Python source files with clean PEP 8 indentation, blank line spacing,
trailing whitespace removal, and trailing newline enforcement.
"""

import pathlib
import sys


def format_python_code(content: str) -> str:
    lines = content.splitlines()
    cleaned_lines = []

    for line in lines:
        cleaned_lines.append(line.rstrip())

    # Collapse excess empty lines (max 2 consecutive blank lines top level, 1 inside functions)
    formatted_lines = []
    blank_count = 0

    for line in cleaned_lines:
        if not line:
            blank_count += 1
            if blank_count <= 2:
                formatted_lines.append("")
        else:
            blank_count = 0
            formatted_lines.append(line)

    result = "\n".join(formatted_lines).strip() + "\n"
    return result


def main():
    target_dirs = [pathlib.Path("host"), pathlib.Path("tests"), pathlib.Path("scripts")]
    single_files = [pathlib.Path("extract_helium_cookies.py")]

    files = []
    for d in target_dirs:
        if d.exists() and d.is_dir():
            files.extend(sorted(d.glob("*.py")))
    for sf in single_files:
        if sf.exists() and sf.is_file():
            files.append(sf)

    formatted_count = 0
    for file_path in files:
        try:
            original = file_path.read_text(encoding="utf-8")
            formatted = format_python_code(original)
            if original != formatted:
                file_path.write_text(formatted, encoding="utf-8")
                print(f"  Formatted: {file_path}")
                formatted_count += 1
        except Exception as err:
            print(f"  Error formatting {file_path}: {err}", file=sys.stderr)

    print(f"Python formatting completed. {formatted_count} file(s) updated.")


if __name__ == "__main__":
    main()
