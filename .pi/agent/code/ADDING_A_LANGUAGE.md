# Adding a Language, Stack, or Tool (`code_*`)

Runbook for extending the local pi `code_*` toolset (`~/.pi/agent/code/`).

## Quickstart (Scaffold)

```bash
node ~/.pi/agent/scripts/new-language.mjs \
  --id rust \
  --ext .rs \
  --marker Cargo.toml \
  --skill rust-web
```

Flags:
- `--id <name>` (required): adapter id, e.g. `rust`, `php`, `lua`.
- `--ext <.a,.b>` (required): comma-separated file extensions.
- `--marker <a,b>` (required): comma-separated project root markers.
- `--skill <name>` (optional): also scaffold `skills/<name>/SKILL.md`.
- `--dry-run`: print target paths without writing.

The scaffolder never edits existing files; it prints the 2-line registration snippet for `code/engine.ts`.

---

## Architecture at a Glance

| Layer | File | Per-language? |
|---|---|---|
| Tool registration (pi) | `extensions/code-tools.ts` | No — generic over `engine.ts` |
| Engine + routing | `code/engine.ts` | 2 lines: import + `ADAPTERS` entry |
| Adapter contract | `code/types.ts` | No — `LanguageAdapter` interface |
| Language adapter | `code/<id>-adapter.ts` | **Yes** (plus optional AST helper) |
| Shared fast lint | `code/lint.ts` | No — call `runFastLint(...)` |
| Local coder client | `code/coder.ts` | No — uses `adapter.coderRules` |
| Adapter tests | `tests/code-<id>.test.mjs` | **Yes** |
| Write/edit guard | `extensions/guard.ts` | Optional — only if blocking raw `write`/`edit` |
| Stack skill | `skills/<stack>/SKILL.md` | Optional — framework conventions & TDD rules |

---

## Step-by-Step Checklist

### 1. Implement `code/<id>-adapter.ts`

Implement `LanguageAdapter` from `code/types.ts`:

- `id`: unique lowercase string (e.g. `"rust"`).
- `extensions`: lowercase with leading dot (e.g. `[".rs"]`).
- `templateExtensions` (optional): template files checked by `fastLint`.
- `projectMarkers`: files/dirs identifying project root (e.g. `["Cargo.toml"]`).
- `coderRules`: short bulleted rules injected into the local GPU coder prompt (typing, formatting, idioms, error handling).
- `listSymbols(filePath, source)`:
  - Return `{ header, symbols }`.
  - `startLine` and `endLine` are **1-based inclusive**.
  - Include attached doc comments in `startLine` so `code_read_symbol` / `code_patch_symbol` / `code_delete_symbol` keep comments attached.
  - Prefer a real AST parser when practical (`go-ast.go`, `py-ast.py`, TypeScript compiler API); regex is fine for simple/line-oriented languages (`sh-adapter.ts`, `gdscript-adapter.ts`).
- `fastLint(filePath, source)`:
  - Must be fast (<50ms, synchronous, no subprocesses).
  - Delegate to `runFastLint(filePath, source)` from `./lint.ts` and add any language-specific static checks.
- `check(projectRoot, files?)`:
  - Run the compiler/typechecker/syntax check with a timeout (e.g. 30s).
  - Return `{ ok, errors, warnings }`. Every mutation in `engine.ts` calls `check` and auto-reverts on `!ok`.
- `test(projectRoot, opts?)`:
  - Run tests in a sandboxed temp env (`TMPDIR` / isolated cache if needed) with `opts.timeoutMs ?? 60_000`.
  - Support `opts.filter` and `opts.target` when the runner has them.
  - Return `{ ok, passed, failed, skipped, output, ms, timedOut }`.
- `scaffoldTest(projectRoot, target, opts?)`:
  - Return `{ path, content }` for a failing TDD stub (Red -> Green -> Refactor).
  - Do not write the file inside `scaffoldTest`; `engine.ts` handles writing.
- `secScan(projectRoot, opts?)`:
  - Run installed security scanners; if a binary isn't installed, push its name to `skippedTools` instead of failing.
  - Return `{ ok, findings, toolsRun, skippedTools, ms }`.

#### Optional Capabilities (Option B — see `DECISIONS.md`)

Only implement these when the language/runtime genuinely supports them; omit them otherwise so `code_run` / `code_change_signature` return an explicit `"not supported"` error:

- `run?(projectRoot, opts?)`: headless bounded run (e.g. Godot main scene, `go run`).
- `changeSignature?(projectRoot, file, funcName, newParams, opts?)`: update signature + call sites atomically.

### 2. Register in `code/engine.ts`

1. Import `<id>Adapter` from `./<id>-adapter.ts`.
2. Add it to `ADAPTERS` **before `shAdapter`**.
   - **Order matters**: `adapterForProject()` walks `ADAPTERS` in order. `shAdapter` uses `.git` as its marker and must stay last so specific markers (`go.mod`, `Cargo.toml`, `pyproject.toml`, `project.godot`, etc.) always win.
   - **Marker files gate writes too.** `extensions/guard.ts` blocks `write`/`edit`/bash writes to `.go`, `.gd`, and `.py` only when the matching marker (`go.mod`, `project.godot`, `pyproject.toml`) sits between the file and the root. A marker-less file is not blocked, so raw writes slip through, except pi's own `code/*.go` and `code/*.py`, which are always gated (`isToolingCodeFile`). If you add a language, add its gate in `guard.ts` (`isXSource`) and document the marker here.

### 3. Write Tests in `tests/code-<id>.test.mjs`

Use `node:test` + `node:assert/strict` with a temp fixture dir (`mkdtempSync` + `finally { rmSync(..., { recursive: true, force: true }); }`). Cover:
- `listSymbols` + `readSymbol` (including doc comments)
- `patchSymbol` + `deleteSymbol` (and auto-revert on invalid code)
- `checkProject` (pass + fail)
- `runTests` / `scaffoldTest` (if toolchain is installed; skip gracefully if missing)
- `secScan` (verifies `toolsRun` / `skippedTools` shape)

### 4. Verify

```bash
~/.pi/agent/tests/run.sh
```

Or run just the new test + capability suite:

```bash
node --test ~/.pi/agent/tests/code-<id>.test.mjs ~/.pi/agent/tests/code-capabilities.test.mjs
```

### 5. Optional: Guard Rules (`extensions/guard.ts`)

Only needed if you want to block raw `write`/`edit` and inline script runners (`python`/`node`/`perl`/`ruby`) from mutating `<ext>` files inside a project so the model is forced through `code_*`.
- Follow the `isGo` / `isPy` pattern in `extensions/guard.ts`.
- Add a test case to `tests/guard.test.mjs`.

### 6. Optional: Stack Skill (`skills/<stack>/SKILL.md`)

Add a skill when a framework/stack has conventions beyond the language itself (e.g. `go-htmx`, `python-fastapi-htmx`).
- Keep frontmatter `name` and `description` sharp—pi uses `description` to decide when to load the skill.
- Include: tool preference (`code_*`), TDD workflow, security defaults, and framework gotchas.

### 7. Record Changes

- Add an entry to `~/.pi/agent/CHANGELOG.md`.
- If you made an architectural trade-off, log it in `~/.pi/agent/DECISIONS.md`.

---

## Adding a New Generic Tool vs Optional Capability

Per `DECISIONS.md` (2026-12-14):
- **Do not** create a language-specific extension (like a second `godot-tools.ts`) for features that could apply to multiple languages.
- Add an optional method on `LanguageAdapter` in `code/types.ts`, wire the dispatch + explicit `"not supported"` error in `code/engine.ts`, and expose one generic `code_<name>` tool in `extensions/code-tools.ts`.
- Cover both supported and unsupported adapters in `tests/code-capabilities.test.mjs`.
