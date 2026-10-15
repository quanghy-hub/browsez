#!/usr/bin/env python3
"""
Python Logic & Syntax Linter for Reel project.
Uses Python stdlib (ast, tokenize, sys, pathlib) for zero-dependency static analysis.
"""

import os
import ast
import builtins
import pathlib
import sys

BUILTIN_NAMES = set(dir(builtins)) | {
    "__file__",
    "__name__",
    "__doc__",
    "__package__",
}


class CodeLinter(ast.NodeVisitor):

    def __init__(self, filename: str, source: str):
        self.filename = filename
        self.source = source
        self.lines = source.splitlines()
        self.errors = []
        self.warnings = []

    def log_error(self, line: int, col: int, message: str):
        self.errors.append(f"{self.filename}:{line}:{col}: error: {message}")

    def log_warning(self, line: int, col: int, message: str):
        self.warnings.append(
            f"{self.filename}:{line}:{col}: warning: {message}"
        )

    def visit_FunctionDef(self, node: ast.FunctionDef):
        # Check for mutable default arguments
        for default in node.args.defaults + node.args.kw_defaults:
            if default is not None and isinstance(
                default, (ast.List, ast.Dict, ast.Set)
            ):
                self.log_warning(
                    default.lineno,
                    default.col_offset,
                    f"Mutable default argument found in function '{node.name}'",
                )

        # Check for unreachable code after return/raise
        has_returned = False
        for stmt in node.body:
            if has_returned:
                self.log_warning(
                    stmt.lineno,
                    stmt.col_offset,
                    f"Unreachable code statement in function '{node.name}'",
                )
                break
            if isinstance(stmt, (ast.Return, ast.Raise)):
                has_returned = True

        self.generic_visit(node)

    def visit_ExceptHandler(self, node: ast.ExceptHandler):
        if node.type is None:
            self.log_warning(
                node.lineno,
                node.col_offset,
                "Bare 'except:' handler used. Consider catching specific exceptions.",
            )
        self.generic_visit(node)


def lint_python_file(file_path: pathlib.Path) -> tuple[list[str], list[str]]:
    filename = str(file_path)
    try:
        source = file_path.read_text(encoding="utf-8")
    except Exception as err:
        return [f"{filename}:0:0: error: Cannot read file: {err}"], []

    # 1. Check syntax with AST parse
    try:
        tree = ast.parse(source, filename=filename)
    except SyntaxError as syn_err:
        return [
            f"{filename}:{syn_err.lineno}:{syn_err.offset}: error: SyntaxError: {syn_err.msg}"
        ], []

    # 2. Run AST visitor logic checks
    linter = CodeLinter(filename, source)
    linter.visit(tree)

    # 3. Line length warnings (>120 chars)
    for idx, line in enumerate(linter.lines, start=1):
        if len(line) > 120 and not line.strip().startswith(("#", "http://", "https://")):
            linter.log_warning(
                idx, 120, f"Line length exceeds 120 characters ({len(line)})"
            )

    return linter.errors, linter.warnings


def main():
    target_dirs = [pathlib.Path(os.environ.get("REEL_HOST_DIR", "host")), pathlib.Path("tests")]
    single_files = [pathlib.Path("extract_helium_cookies.py")]

    files = []
    for d in target_dirs:
        if d.exists() and d.is_dir():
            files.extend(sorted(d.glob("*.py")))
    for sf in single_files:
        if sf.exists() and sf.is_file():
            files.append(sf)

    total_errors = []
    total_warnings = []

    for f in files:
        errs, warns = lint_python_file(f)
        total_errors.extend(errs)
        total_warnings.extend(warns)

    print(f"Linting {len(files)} Python files...")

    for w in total_warnings:
        print(f"  [WARN] {w}")
    for e in total_errors:
        print(f"  [ERROR] {e}")

    if total_errors:
        print(
            f"\nPython linting failed with {len(total_errors)} errors and {len(total_warnings)} warnings."
        )
        sys.exit(1)
    else:
        print(
            f"\nPython linting passed successfully ({len(total_warnings)} warnings)."
        )
        sys.exit(0)


if __name__ == "__main__":
    main()
