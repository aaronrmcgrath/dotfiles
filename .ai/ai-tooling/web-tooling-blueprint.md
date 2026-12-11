# Generic Web Tooling Blueprint (Hybrid Cloud/Local)

Reusable architecture and phased plan for building generic websites with `pi` following `~/.ai/ai-tooling/hybrid-ai-tooling-guide.md`.

**Stacks:**
- **Go + HTMX** (stdlib `html/template`, `go/ast`, `go vet`, `go test`, `httptest`)
- **Python + FastAPI + HTMX** (`uv`, stdlib `ast`, `ruff`, `pyright`, `pytest`, `TestClient`, Jinja2)

**Core Operating Principles:**
- **Strategy vs Tactical:** Human owns *what* to work on (design, security, architecture, priorities). AI owns *how* to work on it (tactical implementation inside deterministic checks/gates).
- **KISS:** One generic tool surface (`code_*`) with thin language adapters. No JS bundler/SPA sprawl.
- **Deterministic & Repeatable:** Real AST symbol boundaries, auto-verified edits with auto-revert, sandboxed test runs.
- **Privacy-First:** Secrets never enter context or leave the machine. Local GPU does the heavy lifting.
- **Cost-Safe & Non-Destructive:** Cheap cloud QB + local 14B coder pinned in VRAM; guard blocks destructive git/file operations.

---

## Vocabulary / Key

| Term | Meaning |
|---|---|
| **QB (Quarterback)** | Cloud driver model (`local/auto` in `/mode hybrid`) that plans, reads symbols, writes specs, reviews diffs, and runs checks/tests. |
| **Local Coder** | Local Ollama model (`coder14-ext` on GPU, escalating to `coder32-ext` on 2nd failure) that writes function bodies inside verified boundaries. |
| **Adapter** | Per-language module implementing a shared interface (`detect`, `listSymbols`, `readSymbol`, `replaceSymbol`, `check`, `test`, `secScan`). |
| **Symbol** | Top-level function, method (including Go receiver methods / Python class methods), struct/class, or interface located via real AST. |
| **Guard** | Deterministic `tool_call` hook (`~/.pi/agent/extensions/guard.ts`) that blocks unsafe reads/writes/bash/git before execution. |
| **Secret File** | Files blocked from `read`, `write`, `edit`, and `bash` (`.env`, `.env.*` except `.env.example`/`.env.sample`/`.env.template`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials.json`). |
| **`code_env_keys`** | Deterministic privacy-safe tool that reads `.env` files and returns **only** sorted variable names (and optional `.env.example` diff)—never values. |
| **Fast Lint (<50 ms)** | Sub-second deterministic checks run inside `code_check` on every edit (hardcoded secrets, `template.HTML`, Jinja `| safe`/`Markup(`, `innerHTML`, `shell=True`). |
| **`sec_scan`** | On-demand per-commit security audit (`gosec`, `govulncheck`, `ruff --select S`, `pip-audit`, `gitleaks`). |
| **Soft TDD** | Workflow guided by skill + `code_new_test` scaffold + fast `code_test` runner (unit + HTTP handler tests), without hard-blocking edits yet. |
| **Shrink-Guard** | Protection on `code_patch_symbol` refusing to shrink a ≥20-line symbol by >50% unless `allow_shrink: true` is passed. |
| **Hybrid Gate** | In `/mode hybrid`, `code_patch_symbol` is restricted to ≤5 changed lines or fallback after `code_write_symbol` fails on that `(file, symbol)`. |

---

## Tool Surface (`code_*`)

Single language-agnostic toolset in `~/.pi/agent/extensions/code-tools.ts` (logic in `~/.pi/agent/code/`). Ignores `.gd` files (defers to `godot-tools.ts`).

| Category | Tools |
|---|---|
| **Read / Inspect** | `code_list_symbols`, `code_read_symbol`, `code_env_keys` |
| **Mutate (verified + auto-revert)** | `code_new_file`, `code_write_symbol`, `code_patch_symbol`, `code_delete_symbol` |
| **Verify & Audit** | `code_check`, `code_test`, `code_new_test`, `sec_scan` |

HTML/template files (`.html`, `.tmpl`) stay on normal `read` + `edit` and are validated by `code_check` (template parse + XSS/secret lint).

---

## Phased Rollout & TODO

### Phase 0 — Tooling & Privacy Baseline
- [x] Install local binaries: `uv`, `ruff`, `pyright`, `gitleaks` (via `pacman`), plus `gosec`, `govulncheck` (via `go install`).
- [x] Upgrade `guard.ts`:
  - Block `read`/`write`/`edit`/`bash` on secret files (keep `.env.example`/`.env.sample`/`.env.template` readable).
  - Refactor project detection into extensible project markers (`project.godot`, `go.mod`, `pyproject.toml`).
  - Keep all existing Godot guard behavior & tests green.
- [x] Build `code_env_keys` tool (`~/.pi/agent/code/env-keys.ts` + `~/.pi/agent/extensions/code-tools.ts`).
- [x] Add unit tests in `~/.pi/agent/tests/` (`guard.test.mjs`, `env-keys.test.mjs`).

### Phase 1 — Core `code_*` Engine + Go + HTMX Adapter
- [x] Define `LanguageAdapter` interface + local coder runner (`coder14-ext` → `coder32-ext` escalation, dynamic per-language system prompt, `local-routing.jsonl` logging).
- [x] Implement Go adapter:
  - `go/ast` helper (exact symbols & line ranges).
  - `code_check`: `go vet`, `go build`, `html/template` parse check, <50 ms secret/XSS/timeout lint.
  - `code_test`: `go test -race -timeout 30s` (sandboxed `TMPDIR`) + `httptest` scaffold in `code_new_test`.
  - `sec_scan`: `gosec ./...`, `govulncheck ./...`, `gitleaks detect --no-git`.
- [x] Enable `.go` enforcement in `guard.ts` inside `go.mod` projects.
- [x] Unit tests against a temp Go + HTMX fixture project.

### Phase 2 — Python + FastAPI + HTMX Adapter
- [x] Implement Python adapter (`uv`-first, `.venv` fallback):
  - Python stdlib `ast` helper (funcs, async defs, classes, methods, decorators).
  - `code_check`: `ruff check`, `pyright`, Jinja2 parse check, <50 ms secret/XSS/`shell=True` lint.
  - `code_test`: `uv run pytest` (sandboxed temp dir, timeout) + FastAPI `TestClient` scaffold in `code_new_test`.
  - `sec_scan`: `ruff check --select S`, `pip-audit`, `gitleaks`.
- [x] Enable `.py` enforcement in `guard.ts` inside `pyproject.toml` projects.
- [x] Unit tests against a temp Python + FastAPI + HTMX fixture project.

### Phase 3 — Skills, Observability & Real-World Shakeout
- [x] Add concise skills in `~/.ai/skills/` (Go + HTMX, Python + FastAPI + HTMX, Soft TDD, Web/HTMX Security) and run `compile-ai-config`.
- [x] Extend stats CLI to report `code_*` + `sec_scan` metrics alongside `gd_*`.
- [x] Test-drive on a real generic website idea (Go + HTMX first), inspect `local-routing.jsonl`, and tighten friction points (`go-ast` top-level `var`/`const` support + `code_new_file` local-coder `spec` mode).

### Phase 4 — Self-Hosting Adapters (TypeScript/Node + Bash) & v1.1 Polish
- [x] Install `goimports` and `pip-audit`; wire `goimports -w` into Go adapter before `go vet`/`go build`.
- [x] Serialize local Ollama coder calls (1-at-a-time queue in `coder.ts`) and silence ESM warning (`"type": "module"`).
- [x] Implement TypeScript/Node adapter (`ts-adapter.ts` — `.ts`/`.mts`/`.js`/`.mjs`, `stripTypeScriptTypes` + `node --check` + `tsc --noEmit`, `node --test`, `npm audit` + `gitleaks`).
- [x] Implement Bash adapter (`sh-adapter.ts` — `.sh`/`.bash`, `bash -n`, optional `shellcheck`, `gitleaks`).
- [x] Unit tests (`code-ts.test.mjs`, `code-sh.test.mjs`, `code-go.test.mjs` auto-import) — 54/54 passing.
- [x] Hardening from Go marathon shakeout: `withFileMutationQueue` per-file serialization + atomic `code_move_symbol` (59/59 passing) + `node` added to destructive `git` guard.

### Optional Follow-Ups (Only When Needed)
- [ ] Real-world shakeout of `ts-adapter.ts` on a `pi` extension or TS/JS project.
- [ ] Optional `pi-extension` skill in `~/.ai/skills/domains/` (encoding `ExtensionAPI`, `typebox`, `withFileMutationQueue`, `node:test`).
- [ ] Optional Ollama disk cleanup (~24 GB): `ollama rm coder32-ext qwen2.5-coder:32b llama3.1:8b llama31-ext`.
- [ ] Future adapter: C / C++ (`c-adapter.ts` using Universal `ctags`, `cmake`/`make` + `clang`/`gcc`, `ctest` + ASan/UBSan, `cppcheck` + `gitleaks`).
