# AI tooling roadmap

Scope: local dev tooling for pi (`~/.pi/agent`) and the session observer (`pi-session`).

## Constraints

- Read-only diagnostics. `pi-session` never writes to session files and never talks to other sessions.
- Gates stay on. Lint and compile checks are not relaxed config-wide; any exception is per-edit and human-approved.
- Tokens: tools do the deterministic work; the model sees summaries and JSON, not full transcripts.

## Done

- Go write context (2026-12-21): `code_write_symbol` passes package types (full bodies) and func/method signatures from sibling non-test files to the local coder (`go-ast -siblings`, capped at 6000 chars), and fails fast with no coder call when the target file does not parse. Tests in `tests/code-go.test.mjs` (306/306 suite, 14/14 contract). Commit `e47c989`.
- `pi-session` CLI (`list`, `show`, `observe`, `follow`), symlinked to `~/.local/bin`.
- `--json` on `list` and `show`.
- Missing-cwd detection (stale shell after a directory rename).
- Timing: wall-clock span, per-tool seconds, `coder_seconds`, `seconds_per_coder_success`. Heuristic: includes failed attempts (retries count), and `durationMs` may include GPU queueing.
- Coder reliability: `coder_attempts`, `coder_successes`, `coder_failures`, `coder_success_rate` in `show` (text and `--json`).
- Applied (2026-12-16): coder fail-fast notice after 2 failures on one file (message only); code_patch_symbol insert gate raised 5 -> 15 lines (replacements stay at 5). Verify with gate-block rate and longest_coder_retry_chain on the next long session.
- Error classes (heuristic, from message text): coder_gave_up, gate_blocked, shrink_blocked, verify_reverted, symbol_not_found, test_fail, check_fail, scan_finding, edit_mismatch, bad_args, missing_cwd, other.
- Coder failures grouped by target file (recovered from the call's arguments).
- Gate-block rate per tool and longest same-file coder retry chain.
- Guard messages for `.gd` now point to `code_*` (`extensions/guard.ts`). `gd_*` is marked deprecated.
- `coder_gave_up` failure sub-classification (`coder_failure_reasons`) in `pi-session` (text + `--json`). Baseline on `tackboard` (`01a27ae1`): 58% (52/90) are `undefined_symbol` (26) + `type_or_sig_mismatch` (26); `unused_import_or_var` is 4.
- Hygiene (2026-12-21): tracked `.ai/ai-tooling/` and `.pi/agent/` source/config in `dotfiles` (secrets/logs/sessions excluded, `gitleaks` clean); bound `searxng` to `127.0.0.1:8888`; synced `DECISIONS.md`, `settings.json`, `code-tools.ts`, and `machine.md`.

## Next

- [x] `code_test` multi-target bug (2026-12-22, commit `13d3873`): the agent passed `./a ./b` as one arg, so `go test` failed with 'directory not found'. Targets are now split on whitespace. Test in `tests/code-go.test.mjs` fails on the old code and passes with the fix.
- [x] Session `01a29a53` (tackboard) `syntax_error` investigation (2026-12-22): NOT a coder-output bug on its own. Chain: (1) agent stubbed `New` via `code_patch_symbol` with a wrong signature (`New(cfg Config)` vs real `New(st, logger)`), reverted by vet; (2) shrink-guard blocked a second stub; (3) the `code_write_symbol` on `NewWithConfig` asked for a one-field insert, and the coder returned a whole-function rewrite that did not fit (2 attempts, both failed, only coder FAIL in the routing log). Follow-up (a) done (2026-12-22, commit `2c4a453`): `code_patch_symbol` refuses a Go func/method replacement whose declaration (text before the body brace) differs from the existing one, unless `allow_signature_change: true`. Refusal writes nothing. Go only. Tests: refusal + no-write, allowed body edit, `goSignatureOf` unit; the refusal test fails with the guard disabled. Suite 317/317. Follow-up (b) checked (2026-12-22): 20 most recent sessions, 479 coder attempts, 310 ok (65%). Failure reasons: undefined_symbol 38, type_or_sig_mismatch 27, other 22, syntax_error 13 (~11%), missing_module 6. The whole-function-reply pattern is not measured in the logs (no reply-shape field), so it is not confirmed as the driver of syntax_error. Decision: no coder prompt change yet. The bigger wins are the undefined_symbol and signature classes (context). Open follow-up (b) Single-field inserts get whole-function replies; consider an insert-line mode or a tighter spec template. (b) needs a bench before any coder prompt change.
- [ ] Confirm `code_write_symbol` Go pass rate reaches 80%+ on real sessions (live A/B on 3 cross-file tasks: 2/6 without sibling context -> 6/6 with it, `coder14-ext`; the 2 easy tasks passed in both arms, so they don't discriminate). Sibling context and pre-flight are in; log history shows 71% Go over all sessions.
- [x] Ollama VRAM tuning (2026-12-21): `OLLAMA_FLASH_ATTENTION=1` + `OLLAMA_KV_CACHE_TYPE=q8_0` kept on. coder32-ext: 22 GB / 70% GPU (flags) vs 24 GB / 64% GPU (off); Go A/B identical (4/6 no siblings, 6/6 with). Speed not conclusively compared. Flags-off config saved as `context.conf.off`/`.bak`. Keep coder32-ext. `qwen2.5-coder:32b` shares its 19 GB blob with `coder32-ext`, so removing the tag frees no space (the blob must stay). Removed the `qwen2.5-coder:32b` entry from `models.json`; the Ollama tag stays installed by choice.
- [ ] Compare `seconds_per_coder_success` and `coder_success_rate` across sessions to judge coder-model or retry changes (and verify the Dec 16 fail-fast + 15-line insert gate on the next long session).
- [x] Write-gate coverage (2026-12-21): scanned session transcripts for `write`/`edit` on .go/.gd/.py. Most raw writes are unresolvable paths (not confirmed bypasses). Confirmed marker-less raw writes: 7, all in `~/.pi/agent/code/*.go|*.py` (pi's own tooling has no go.mod) plus one `.py` in a non-Godot folder. Gate is intentionally permissive without a marker. Documented the marker dependency in `code/ADDING_A_LANGUAGE.md`. Follow-up (2026-12-21): pi's own `code/*.go|*.py` are always gated (`isToolingCodeFile` in `guard.ts`, tests in `guard.test.mjs`), without adding a go.mod to the tooling dir.
- [x] Document the marker-file dependency for the `.go`/`.gd`/`.py` gate rules (`code/ADDING_A_LANGUAGE.md`, 2026-12-21).
- [x] `code_delete_symbol` (2026-12-21): fixed `Type.Method` lookup for Go pointer receivers (`findSymbol`), and added a reference pre-check that refuses a delete while the name is still referenced, listing `file:line` (nothing written). Approximate: bare-name text search, so comments and strings count as references. No GDScript test covers the pre-check yet.
- [x] `code_change_signature` (0/5) (2026-12-21): not a bug. The only recent call was on Go, which is not implemented. Kept GDScript-only; Go support deferred (not worth it without demand).
- [ ] Confirm `code_*` GDScript path end to end (write, patch, test) on a real `aeon-astra` `.gd` file before relying on it. `code_change_signature` (0/5) was resolved as not-a-bug (see above). `code_delete_symbol` lookup fix shipped (`b7a09ad`), so re-measure its 51% rate on new sessions.

- [x] Verify-cycle review (2026-12-22, local scan, no cloud tokens): 1,428 verify bash turns across sessions. `gd_check` already batches (a file list runs in one Godot process), so a new batch mode would duplicate it. Most waste is raw `godot --headless` bash: 331 compile checks, 128 test runs, 165 imports, 180 other script runs (all history). Last 30 days: 12 raw headless calls across 2 sessions (10 test runs, 1 compile check), used for troubleshooting. Decision: no guard. A block would hit intentional debugging for little gain.
- [x] `gd_run` debugging output (2026-12-22, commit `cd16eba`): reworked the existing tool in place (same name and params). Errors come first (`SCRIPT ERROR`/`Parse Error` attributed to `file`, `GDTEST_FAIL`, `ERROR:`/`Invalid` lines, deduped, capped at 60), then the last 20 raw lines. Summariser `summariseGodotRun` lives in `code/gdscript-adapter.ts`. Tests in `tests/gd-run.test.mjs` (6), plus a real Godot run on a synthetic parse-error fixture. Suite 312/312. Not yet exercised on a real `aeon-astra` `.gd`; that's still the project-scoped check.

## Parked

- Live session-to-session messaging. Use files and `--json` as the handoff format instead.
- Sub-agent orchestration. Evaluate pi's bundled `subagent` example first.
- Retiring `gd_*`. Keep as fallback until `code_*` proves itself on Godot.
