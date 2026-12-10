---
name: web-tdd-security
description: Cross-stack Soft TDD and HTMX/web security checklist (XSS, CSRF, secrets, headers, sec_scan). Load when planning or reviewing web features.
---

# Web Soft TDD & Security Checklist

## Strategy vs Tactical Split

- **Human owns strategy:** what to build, architecture, auth/trust boundaries, security tradeoffs.
- **Agent owns tactical execution:** AST-scoped edits (`code_*`), test-first loops, deterministic verification (`code_check`, `code_test`, `sec_scan`).

## Soft TDD Loop (Unit + HTTP Handlers)

1. **Red:** Use `code_new_test` (`http_handler: true` for routes, `false` for pure logic) and run `code_test` to confirm it fails for the right reason.
2. **Green:** Write the minimal implementation via `code_write_symbol` and run `code_test` until passing.
3. **Refactor:** Clean up while keeping `code_check` and `code_test` green.

## HTMX & Web Security Checklist

- **Auto-escaping intact:** No `template.HTML` (Go), no `| safe` / `Markup()` (Jinja2), no `innerHTML`, no template interpolation inside `hx-on*`.
- **CSRF on state changes:** All cookie-auth `POST`/`PUT`/`PATCH`/`DELETE` handlers verify origin/CSRF token (`hx-headers` + `SameSite=Lax`/`Strict`, `HttpOnly`, `Secure`).
- **Auth & Authorization:** Every protected route checks session/user ownership server-side—never trust hidden form fields or client-sent IDs alone.
- **Headers:** Set `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and a baseline `Content-Security-Policy`.
- **Secrets & Privacy:** `.env` and key files stay unreadable to agents; inspect env var names only via `code_env_keys`. Never hardcode credentials or log secrets/PII.
- **Pre-commit gate:** Run `code_check`, `code_test`, and `sec_scan` before committing.
