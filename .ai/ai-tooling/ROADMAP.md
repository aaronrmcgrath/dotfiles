# AI tooling roadmap

Scope: local dev tooling for pi (`~/.pi/agent`) and the session observer (`pi-session`).

## Constraints

- Read-only diagnostics. `pi-session` never writes to session files and never talks to other sessions.
- Gates stay on. Lint and compile checks are not relaxed config-wide; any exception is per-edit and human-approved.
- Tokens: tools do the deterministic work; the model sees summaries and JSON, not full transcripts.

## Done

- `pi-session` CLI (`list`, `show`, `observe`, `follow`), symlinked to `~/.local/bin`. `--json` on `list` and `show`.
- Missing-cwd detection (stale shell after a directory rename).
- Timing: wall-clock span, per-tool seconds, `coder_seconds`, `seconds_per_coder_success`. Heuristic: includes failed attempts (retries count), and `durationMs` may include GPU queueing.
- Coder reliability: `coder_attempts`, `coder_successes`, `coder_failures`, `coder_success_rate` in `show` (text and `--json`).
- Error classes (heuristic, from message text): coder_gave_up, gate_blocked, shrink_blocked, verify_reverted, symbol_not_found, test_fail, check_fail, scan_finding, edit_mismatch, bad_args, missing_cwd, other.
- Coder failures grouped by target file. Gate-block rate per tool. Longest same-file coder retry chain.
- `coder_gave_up` sub-classification (`coder_failure_reasons`). Baseline on `tackboard` (`01a27ae1`): 58% (52/90) are `undefined_symbol` (26) + `type_or_sig_mismatch` (26).
- Go write context (2026-12-21, `e47c989`): `code_write_symbol` passes package types and func/method signatures from sibling non-test files to the local coder (`go-ast -siblings`, capped at 6000 chars), and fails fast with no coder call when the target file does not parse. Live A/B on 3 cross-file tasks: 2/6 without sibling context, 6/6 with.
- Applied (2026-12-16): coder fail-fast notice after 2 failures on one file (message only); `code_patch_symbol` insert gate raised 5 -> 15 lines (replacements stay at 5).
- Ollama VRAM tuning (2026-12-21, `b68cf63`): `OLLAMA_FLASH_ATTENTION=1` + `OLLAMA_KV_CACHE_TYPE=q8_0` kept on. coder32-ext: 22 GB / 70% GPU (flags) vs 24 GB / 64% GPU (off); Go A/B identical. Flags-off config saved as `context.conf.off`/`.bak`.
- `qwen2.5-coder:32b` (2026-12-22): shares its 19 GB blob with `coder32-ext`, so removing the tag frees no space. Removed its `models.json` entry (`25ff38d`); the Ollama tag stays installed by choice.
- Write-gate coverage (2026-12-21, `ecad04d`): scanned transcripts for raw writes on .go/.gd/.py. Confirmed marker-less raw writes all in pi's own `code/*.go|*.py`. Marker dependency documented in `code/ADDING_A_LANGUAGE.md`. Pi's own `code/*.go|*.py` are always gated (`isToolingCodeFile` in `guard.ts`, `2516e9c`).
- `code_delete_symbol` (2026-12-21): `Type.Method` lookup for Go pointer receivers fixed (`b7a09ad`). Reference pre-check refuses a delete while the name is still referenced, listing `file:line`, nothing written (`ed521c6`). Approximate: bare-name text search, so comments and strings count as references. No GDScript test covers the pre-check yet.
- `code_change_signature` (0/5, 2026-12-21): not a bug. The only recent call was on Go, which is not implemented. Kept GDScript-only; Go support deferred.
- Verify-cycle review (2026-12-22, local scan, no cloud tokens): 1,428 verify bash turns. `gd_check` already batches, so a new batch mode would duplicate it. Most waste is raw `godot --headless` bash. Decision: no guard; a block would hit intentional debugging for little gain.
- `gd_run` debugging output (2026-12-22, `cd16eba`): reworked in place (same name and params). Errors first (`SCRIPT ERROR`/`Parse Error` attributed to file, `GDTEST_FAIL`, `ERROR:`/`Invalid`, deduped, capped at 60), then the last 20 raw lines. Summariser `summariseGodotRun` in `code/gdscript-adapter.ts`. Tests in `tests/gd-run.test.mjs`. Not yet exercised on a real `aeon-astra` `.gd`.
- `code_test` multi-target bug (2026-12-22, `13d3873`): `./a ./b` was passed to `go test` as one arg ("directory not found"). Targets now split on whitespace. Test fails on the old code, passes with the fix.
- `code_patch_symbol` signature guard (2026-12-22, `2c4a453`): refuses a Go func/method replacement whose declaration (text before the body brace) differs from the existing one, unless `allow_signature_change: true`. Refusal writes nothing. Go only. Motivated by session `01a29a53`, where a stub with a wrong signature was retried.
- Session `01a29a53` (tackboard) `syntax_error` investigation (2026-12-22): not a coder-output bug on its own. Chain: a stub `New` with a wrong signature was reverted by vet; the shrink-guard blocked a second stub; then a one-field insert on `NewWithConfig` came back as a whole-function rewrite that did not fit. Only coder FAIL in the routing log for that session.
- Hygiene (2026-12-21): tracked `.ai/ai-tooling/` and `.pi/agent/` source/config in `dotfiles` (secrets/logs/sessions excluded, `gitleaks` clean); bound `searxng` to `127.0.0.1:8888`; synced `DECISIONS.md`, `settings.json`, `code-tools.ts`, and `machine.md`.

Suite: 317/317 (`tests/run.sh`), contract 14/14 (`scripts/check-extensions.mjs`), as of 2026-12-22.

## Next

- [ ] Go `code_write_symbol` pass rate vs 80% target (measured 2026-12-22, routing log, 502 `.go` calls): final success 73.9% (371/502), NOT met. First-attempt success 53.6% (269/502); 46.4% needed a retry. Retries recover most failures at 3 attempts (90/94) but rarely at 2 (12/136). Per session (>=3 Go calls, 16 sessions): 11 of 16 at or above 80%. Definition note: per call, counts `.go` targets only, not whole Go sessions. First-attempt failure reasons (2026-12-22, 233 retried Go calls, proportional estimate from each session's `coder_failure_reasons`; 180 attributable, 53 in sessions with no reason data): other 43%, undefined_symbol 25%, type_or_sig_mismatch 16%, syntax_error 8%, unused 4%, missing_module 2%, lint 2%. Context-type failures (undefined + signature) are about 41% of attributed retries. Caveats: the estimate assumes uniform reasons within a session, and the 43% `other` bucket is unnamed. Follow-up done (2026-12-22, commit `241270e`): `other` shrank from 25% to 7% on the same 151 coder-failure results (27 reclassified). Real Go compiler errors were landing in `other`: `unknown field` -> undefined_symbol; `redeclared`/`already declared` -> new duplicate_decl; `(no value) used as value`, `is not constant`, `multiple-value` -> type_or_sig_mismatch; `expected declaration` -> syntax_error. Gate refusals (`Hybrid gate blocked`, `In hybrid mode`) split into gate_refused so they are not counted as coder failures. Test: `tests/test_classify_coder_failure.py` (10 tests, pass). Lint rejections (`Fast lint rejected`) now classify as lint_or_security (`46d0074`). Current figures on the 151 coder-failure results: undefined_symbol 36%, type_or_sig_mismatch 21%, syntax_error 13%, other 7%, gate_refused 7%. Context-type (undefined + signature) = 57%. Note: the per-session proportional estimate for the Go retry breakdown is NOT reliable. It gives `other` 29% only because two low-failure sessions (01a299aa, 01a27776) have 80-100% `other` shares from a handful of classified failures; use the raw count above instead.
- [ ] Compare `seconds_per_coder_success` and `coder_success_rate` across sessions to judge coder-model or retry changes. Also verify the Dec 16 fail-fast and 15-line insert gate on the next long session.
- [x] Go context bench (2026-12-22, `scripts/bench-go.mjs`, commit `87fb780`): 6 tasks (3 undefined-symbol, 3 signature-mismatch), each needing a fact from a sibling file. Siblings on vs off, `coder14-ext`, 2 reps. Result: no siblings 8/12 (67%), siblings 12/12 (100%). All 4 no-sibling failures are the two tasks needing a method or interface signature from another file. Widened (2026-12-22, commit `a581bac`): 12 tasks x 4 reps per arm (96 coder calls). Result: no siblings 36/48 (75%), siblings 48/48 (100%). undefined_symbol 12/20 -> 20/20; type_or_sig_mismatch 24/28 -> 28/28. Sibling context moved exactly the tasks that need a named method, field, or signature from another file (`undefined_method_user_repo`, `iface_quote_sig`, `nested_struct_field`); the other 8 pass in both arms. Control added (2026-12-22, commit `cd46bc3`): 6 no-sibling-fact tasks (`control_no_sibling`, stdlib or pure logic, empty sibling files). Result: control 24/24 in both arms, so sibling context does not change easy tasks, and the bench is not rewarding context generally. Limit: the control cannot show context HURTING easy tasks, because nothing fails on this model. Context classes unchanged: 36/48 -> 48/48 (72 calls total). Bug found and fixed along the way: `goSignatureOf` took text from the start of the source, so a leading `const (...)` block polluted the signature and the guard refused a correct answer (`iota_status_const` 0/4 with siblings). Now it starts at the `func` keyword. Test added. Caveats: one model (`coder14-ext`), one bench; the 100% with siblings is a ceiling on this task set, not a general rate.
- [ ] Coder `syntax_error` (single-line inserts sometimes get whole-function replies). Not confirmed in logs (no reply-shape field). No prompt change until measured. Deprioritised behind the undefined_symbol and signature classes.
- [ ] `code_delete_symbol` GDScript pre-check: no test coverage yet. Needs a `.gd` fixture.
- [ ] `code_*` GDScript end to end (write, patch, test) on a real `aeon-astra` `.gd` file. Project-scoped session needed.
- [ ] `gd_run` on a real `aeon-astra` `.gd` file. Project-scoped session needed.
- [ ] Re-measure `code_delete_symbol` refusal rate on new sessions (previous 51% figure predates the lookup fix in `b7a09ad`).

## Parked

- Live session-to-session messaging. Use files and `--json` as the handoff format instead.
- Sub-agent orchestration. Evaluate pi's bundled `subagent` example first.
- Retiring `gd_*`. Keep as fallback until `code_*` proves itself on Godot.
- Option 3 from verify-cycle review (absorb verify into edit output). Changes core `write`/`edit` output. Hold until the steering change is measured.
