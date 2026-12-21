#!/usr/bin/env python3
"""Minimal stdlib AST symbol extractor and template syntax checker for code_* tools."""

import ast
import json
import os
import sys
from pathlib import Path


def _format_func_sig(node: ast.FunctionDef | ast.AsyncFunctionDef) -> str:
    prefix = "async def " if isinstance(node, ast.AsyncFunctionDef) else "def "
    args = ast.unparse(node.args)
    ret = f" -> {ast.unparse(node.returns)}" if node.returns is not None else ""
    return f"{prefix}{node.name}({args}){ret}:"


def _start_line(node: ast.AST) -> int:
    line = getattr(node, "lineno", 1)
    decs = getattr(node, "decorator_list", None) or []
    if decs:
        line = min(line, *(getattr(d, "lineno", line) for d in decs))
    return line


def outline_file(path: str) -> None:
    src = Path(path).read_text(encoding="utf-8")
    tree = ast.parse(src, filename=path)

    header_lines: list[str] = []
    symbols: list[dict] = []

    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            header_lines.append(ast.unparse(node))
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            symbols.append(
                {
                    "name": node.name,
                    "qualifiedName": node.name,
                    "kind": "func",
                    "signature": _format_func_sig(node),
                    "startLine": _start_line(node),
                    "endLine": node.end_lineno or node.lineno,
                }
            )
        elif isinstance(node, ast.ClassDef):
            bases = ", ".join(ast.unparse(b) for b in node.bases)
            sig = f"class {node.name}({bases}):" if bases else f"class {node.name}:"
            symbols.append(
                {
                    "name": node.name,
                    "qualifiedName": node.name,
                    "kind": "class",
                    "signature": sig,
                    "startLine": _start_line(node),
                    "endLine": node.end_lineno or node.lineno,
                }
            )
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    symbols.append(
                        {
                            "name": item.name,
                            "qualifiedName": f"{node.name}.{item.name}",
                            "kind": "method",
                            "signature": _format_func_sig(item),
                            "startLine": _start_line(item),
                            "endLine": item.end_lineno or item.lineno,
                        }
                    )

    out = {"header": "\n".join(header_lines), "symbols": symbols}
    json.dump(out, sys.stdout)
    sys.stdout.write("\n")


def check_templates(root: str, files: list[str] | None = None) -> None:
    skip_dirs = {".git", ".venv", "venv", "__pycache__", "node_modules", ".pytest_cache", ".ruff_cache"}
    exts = {".html", ".jinja", ".jinja2"}
    errors: list[str] = []

    try:
        from jinja2 import Environment, TemplateSyntaxError  # type: ignore

        env = Environment(autoescape=True)
        has_jinja = True
    except Exception:
        env = None
        TemplateSyntaxError = Exception  # type: ignore
        has_jinja = False

    def candidates() -> list[Path]:
        if files is not None:
            return [Path(root) / f for f in files if Path(f).suffix.lower() in exts]
        found: list[Path] = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in skip_dirs and not d.startswith(".")]
            found.extend(Path(dirpath) / f for f in filenames if Path(f).suffix.lower() in exts)
        return found

    for fpath in candidates():
        rel = str(fpath.relative_to(root))
        try:
            content = fpath.read_text(encoding="utf-8")
        except Exception as exc:
            errors.append(f"{rel}: {exc}")
            continue
        if has_jinja and env is not None:
            try:
                env.parse(content)
            except TemplateSyntaxError as exc:
                lineno = getattr(exc, "lineno", "?")
                errors.append(f"{rel}:{lineno}: Jinja2 syntax error: {exc}")
        else:
            if content.count("{{") != content.count("}}"):
                errors.append(f"{rel}: unbalanced '{{{{' / '}}}}' template delimiters")
            if content.count("{%") != content.count("%}"):
                errors.append(f"{rel}: unbalanced '{{%' / '%}}' template delimiters")

    if errors:
        for e in errors:
            sys.stderr.write(e + "\n")
        sys.exit(1)


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "--check-templates":
        check_templates(sys.argv[2], sys.argv[3:] or None)
        return
    if len(sys.argv) != 2:
        sys.stderr.write("usage: py-ast.py <file.py> | py-ast.py --check-templates <dir> [rel_file ...]\n")
        sys.exit(2)
    try:
        outline_file(sys.argv[1])
    except SyntaxError as exc:
        sys.stderr.write(f"{exc.filename}:{exc.lineno}: SyntaxError: {exc.msg}\n")
        sys.exit(1)


if __name__ == "__main__":
    main()
