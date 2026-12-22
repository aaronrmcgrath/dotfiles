---
name: go-htmx
description: "Go + stdlib html/template + HTMX rules: code_* symbol edits, httptest TDD, and web security defaults. Load when working in Go web projects (go.mod)."
---

# Go + HTMX

## Stack & Structure

- **Stdlib first:** `net/http` (Go 1.22+ method+path routing `GET /items/{id}`), `html/template`, `log/slog`, `testing`, `net/http/httptest`.
- **Templates:** `.html` / `.tmpl` parsed with `html/template` (never `text/template` for HTML). Keep partials small for HTMX swaps (`hx-get`, `hx-post`, `hx-target`, `hx-swap`).
- **Formatting:** tabs (`gofmt` standard). Explicit error handling; never ignore returned errors silently.

## Tooling & Editing Discipline

- Use **`code_list_symbols`** and **`code_read_symbol`** before editing `.go` files.
- Use **`code_new_file`** for new `.go` files, **`code_write_symbol`** (local GPU coder) by default for functions/methods/types, **`code_patch_symbol`** only for ≤5-line surgical edits or coder fallback, and **`code_delete_symbol`** to remove symbols.
- Edit `.html` / `.tmpl` templates with normal `read` + `edit`, then run **`code_check`** to validate `html/template` syntax and fast security lint.
- Never read `.env` or secret files directly. Use **`code_env_keys`** for variable names only.
- Never run raw `go test` in `bash`; use **`code_test`** (sandboxed `TMPDIR`, `-race`, hard timeout).

## Soft TDD Workflow

1. Scaffold a failing test with **`code_new_test`** (`http_handler: true` for `httptest` route tests, or `false` for table-driven unit tests).
2. Run **`code_test`** to confirm Red.
3. Implement with **`code_write_symbol`**, run **`code_test`** until Green, then refactor.

## Security Defaults

- **XSS:** Never wrap user input in `template.HTML`, `template.JS`, `template.CSS`, `template.URL`, or `template.HTMLAttr`. Never interpolate `{{...}}` inside `hx-on*` attributes. The one sanctioned exception is `internal/module/rss/summary.go` (`SANCTIONED_TEMPLATE_CONVERSIONS` in `code/lint.ts`); the lint gate flags these conversions in every other Go file.
- **CSRF:** Cookie-authenticated mutating routes (`POST`/`PUT`/`DELETE`) must enforce CSRF protection (`http.CrossOriginProtection` or CSRF token via `hx-headers` + `SameSite=Lax`/`Strict` + `HttpOnly` + `Secure` cookies).
- **HTTP timeouts:** Always configure `&http.Server{ReadHeaderTimeout: ..., ReadTimeout: ..., WriteTimeout: ..., IdleTimeout: ...}`; avoid bare `http.ListenAndServe`.
- **SQL & Secrets:** Parameterized queries only (`$1`/`?`), never string concatenation. Load secrets from env vars. Run **`sec_scan`** (`gosec`, `govulncheck`, `gitleaks`) before committing.
