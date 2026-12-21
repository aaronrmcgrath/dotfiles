---
name: python-fastapi-htmx
description: "Python 3 + uv + FastAPI + Jinja2 + HTMX rules: code_* symbol edits, pytest/TestClient TDD, and web security defaults. Load when working in Python web projects (pyproject.toml)."
---

# Python + FastAPI + HTMX

## Stack & Environment

- **Env manager:** `uv` (`pyproject.toml` + `.venv`). Keep dependencies declared in `pyproject.toml`.
- **Web stack:** FastAPI + Jinja2 (`Jinja2Templates` with auto-escaping enabled) + HTMX partials.
- **Typing & Style:** 4-space indentation, explicit type annotations on all functions/methods, clean `ruff` + `pyright`.

## Tooling & Editing Discipline

- Use **`code_list_symbols`** and **`code_read_symbol`** before editing `.py` files.
- Use **`code_new_file`** for new `.py` files, **`code_write_symbol`** (local GPU coder) by default for functions/async defs/classes/methods, **`code_patch_symbol`** only for ≤5-line surgical edits or coder fallback, and **`code_delete_symbol`** to remove symbols.
- Edit `.html` / `.jinja` templates with normal `read` + `edit`, then run **`code_check`** (`ruff`, `pyright`, Jinja2 syntax + fast security lint).
- Never read `.env` or secret files directly. Use **`code_env_keys`** for variable names only.
- Never run raw `pytest` or `uv run pytest` in `bash`; use **`code_test`** (sandboxed `TMPDIR`, hard timeout).

## Soft TDD Workflow

1. Scaffold a failing test with **`code_new_test`** (`http_handler: true` for FastAPI `TestClient` route tests, or `false` for unit tests).
2. Run **`code_test`** to confirm Red.
3. Implement with **`code_write_symbol`**, run **`code_test`** until Green, then refactor.

## Security Defaults

- **XSS:** Keep Jinja2 `autoescape=True`. Never use `| safe` or `markupsafe.Markup()` on user input. Never interpolate `{{ ... }}` inside `hx-on*` attributes.
- **CSRF:** Cookie-authenticated mutating routes (`POST`/`PUT`/`DELETE`) must enforce CSRF protection (CSRF token header via `hx-headers` + `SameSite=Lax`/`Strict`, `HttpOnly`, `Secure` cookies).
- **Injection & Secrets:** Never use `subprocess(..., shell=True)`, `eval()`, `exec()`, or SQL string interpolation. Load secrets from env vars (`os.environ` / Pydantic `BaseSettings`).
- **Pre-commit audit:** Run **`sec_scan`** (`ruff --select S`, `pip-audit`, `gitleaks`) before committing.
