# Pi agent config changelog

## 2026-12-22 — sanctioned template.HTML exemption in lint

- `code/lint.ts`: `SANCTIONED_TEMPLATE_CONVERSIONS` exempts `internal/module/rss/summary.go` from the Go `template.HTML|JS|CSS|URL|HTMLAttr` XSS check. Matches the whole path or a `/`-prefixed suffix, so `x/notinternal/...` is still flagged. Every other Go file still fails the gate.
- `tests/code-go.test.mjs`: new case covers the sanctioned path, a sibling file, a same-named file elsewhere, and the suffix edge. Mutation check: removing the exemption fails the test.
- `skills/go-htmx/SKILL.md`: XSS rule names the one exception.

## 2026-12-19 — bash blocked from writing extensions/

- `extensions/guard.ts` `decideBash`: blocks bash redirects, rm, mv, cp, tee and sed -i that target a pi extension entry (`~` expanded). Also blocks python/node/perl/ruby inline runners that name an `extensions/*.ts|js` file. Read-only use and `check-extensions.mjs` / `node --test` stay allowed.
- `tests/guard.test.mjs`: 2 new tests (blocks and allows, 9 cases).
- Known gap closed for bash writes. Runtime-built paths remain a heuristic limit.

## 2026-12-19 — auto-revert for extensions/ edits

- `extensions/guard.ts`: `write` and `edit` on a pi-discovered extension (`isPiExtensionEntry`) are snapshotted in `tool_call`. A `tool_result` handler runs `scripts/check-extensions.mjs` (5s timeout, `execFileSync`). On failure it restores the file, or deletes a new one, and returns an `isError` result tagged `[REVERTED]` with the checker's reason. The UI is notified when `hasUI`. Errored tool calls are skipped.
- Exported `isPiExtensionEntry`, `snapshotExtension`, and `revertIfBroken`. The runner and agent dir are injectable for tests.
- `tests/guard.test.mjs`: 5 new tests (path matching, revert of an existing file, deletion of a new broken file, valid edit passes, timeout reason). A mutation check (disabled restore) fails the revert test.
- Cleanups: removed unused `pathToFileURL` import in `tests/extensions-load.test.mjs`. Fixed the `scripts/check-extensions.mjs` header comment (it checks all files).
- Known gap: bash writes into `extensions/` are not checked.
- Docs: `DECISIONS.md` section "Automatic revert for extensions/ edits".
- Verify: `tests/run.sh` 289 to 294 (+5), all passing. `scripts/check-extensions.mjs` passes for all 14 extensions.

## 2026-12-18 — extension startup contract

- Moved `extensions/api-secrets.ts` to `lib/api-secrets.ts` and removed its dummy default export. `api-call.ts` and `api-manage.ts` import from `../lib/`. The api tests copy files into a `extensions/` + `lib/` layout.
- Added `scripts/check-extensions.mjs`: mirrors pi's discovery (top-level `*.ts`/`*.js` and `*/index.ts`), imports each file, asserts `default` is a function, and runs it against a stub `ExtensionAPI`. Prints the failing file and reason, exits 1. Runs in about 0.1s.
- Added `tests/extensions-load.test.mjs`: the same contract over the real extensions, plus negative cases (no default, non-function default, throwing factory, broken import) and discovery rules.
- `tests/stubs/typebox` gained `Literal` and `Union` (used by `task-state.ts`).
- Docs: `DECISIONS.md` section "Extension startup contract" (helper placement, when to run the check, `pi -ne` recovery).
- Verify: `tests/run.sh` 278 to 289, all passing (+11 from extensions-load). `scripts/check-extensions.mjs` passes for all 14 extensions.

## 2026-12-17 — api_manage, keychain secrets, api_call methods

- Added `extensions/api-secrets.ts`: auth sources for `api_call`. `auth.keychain` reads via `secret-tool lookup` through `execFile` (3s timeout, fail closed, error names the service only). `auth.envVar` and `auth.none` as before. One source per service. Legacy `authEnv` still works and cannot be combined with `auth`.
- Added `extensions/api-manage.ts`: `api_manage` tool with `list`, `add`, `remove`. Validates names, URLs (no credentials, query, or fragment), methods, oauth metadata (https, localhost http redirect only), and secret-looking values. Writes atomically with mode 0600. `add` and `remove` need `ctx.ui.confirm` and refuse without UI.
- `api_call`: POST, PUT, and PATCH send JSON bodies. DELETE throws "not implemented" before any request.
- Docs: `docs/api-tools.md` (new), `docs/web-and-api-tools.md` (method and auth lines updated).
- Tests: `tests/api-secrets.test.mjs`, `tests/api-manage.test.mjs`, and new cases in `tests/api-call.test.mjs`. Suite 227 to 275. The keychain is stubbed in all tests. The real `secret-tool` is never called.
- Not verified: a real keychain round-trip. It needs a manual `secret-tool store` and one `api_call`.

## 2026-12-16 — web-guard and scoped api_call
- Added `extensions/web-guard.ts`: `tool_call` guard for `fetch_content` (`url` and `urls`). Blocks non-http(s) schemes and loopback, private, link-local, and local names (SSRF). Honours `robots.txt` for `User-agent: *` (longest-match, 10-min cache, 3s timeout, 404 or unreachable allows). Enforces a 2000ms per-host gap with retry-after in the block reason.
- Added `extensions/api-call.ts`: `api_call` tool limited to services in `~/.pi/agent/api-allowlist.json`. Per-service `allowedMethods`, `authEnv` (secret read at request time, never echoed), `timeoutMs`, `maxBytes` truncation. Rejects absolute URLs and `..` traversal, and does not follow redirects so auth cannot leak cross-host.
- `web-guard` appends a no-bypass guideline to the system prompt (`before_agent_start`, `promptGuidelines`): after a fetch block, do not retry via bash `curl`/`wget`. Guidance only. Bash network access is not blocked (known gap, decided 2026-12-16: option B).
- Docs: `docs/web-and-api-tools.md` (setup, schema, security rules, known limits).
- Review fixes: `api_call` now looks up services with `Object.hasOwn` (`service: "constructor"` previously crashed with a confusing `Invalid URL`). Output no longer recomputes the base path. Redundant Buffer copy removed. Redirect and DNS SSRF are left to pi-web-access's `fetch_content`, which already validates each hop (web-guard does not duplicate it).
- Tests: `tests/web-guard.test.mjs` (26), `tests/api-call.test.mjs` (21, local HTTP mock). Regression tests cover the prototype-key bug and the robots-before-rate-limit ordering.
- `tests/stubs/typebox` gained `Record` and `Any` stubs for the new schema.

## 2026-12-15 — language/stack onboarding runbook and scaffolder
- Added `~/.pi/agent/code/ADDING_A_LANGUAGE.md`: checklist and contract guide for adding a new `code_*` language adapter, optional stack skill, guard rules, or optional `LanguageAdapter` capability.
- Added `~/.pi/agent/scripts/new-language.mjs`: zero-dep CLI scaffolder (`--id`, `--ext`, `--marker`, optional `--skill`, `--dry-run`) that generates `code/<id>-adapter.ts`, `tests/code-<id>.test.mjs`, and optional `skills/<stack>/SKILL.md` without modifying existing files.

## 2026-12-15 — changeSignature hardening and XDG sandbox
- Five targeted security and correctness fixes for `code_change_signature` and `code_run`:
  1. **Path traversal guard in changeSignature**: validate that `resolve(root, rel)` stays inside root by checking `relative(root, abs)` does not start with `..` and is not absolute. Guards both the definition file and all call_edits files.
  2. **Rollback on throw**: wrap the final `check()` and return in try/catch; on any error (not just compile failure), revert all changed files to their originals before rethrowing.
  3. **Stale defMatch.index fix**: after applying call_edits, re-run `defRe.exec(defFile.text)` to get a fresh index before computing the splice position for the new parameters. Prevents corruption when a call above the function definition in the same file is edited first.
  4. **@export/@onready fields in gdClassFields**: update regex from `/^(?:var|const)\s+(\w+)/gm` to `/^(?:@\w+(?:\([^)]*\))?\s+)*(?:var|const)\s+(\w+)/gm` so decorated fields like `@export var` and `@export_range(...) var` are caught by the shadow guard in `writeSymbol`.
  5. **Sandbox XDG dirs in run()**: add optional env param to `runGodot`, create a temp userDir in `run()` with `mkdtempSync(join(tmpdir(), 'gd-run-'))`, pass `XDG_DATA_HOME` and `XDG_CONFIG_HOME` pointing to userDir, and clean up in finally. Prevents `godot --script` tests from writing to the user's real Godot config or data directories.
- Tests: 5 new (1 path traversal, 1 rollback, 1 stale index, 1 @export/@onready, 1 XDG sandbox).
- Suite 173/173. v1 golden matches.
- Scope: GDScript only. Run mode and changeSignature are GDScript-specific.


## 2026-12-15 — semantic guard on generated GDScript
- Problem: `code_write_symbol` could pass the compile check with wrong logic (a local shadowing a class field). Also found: `fastLint` never ran the Godot 4 API checks (`.sorted()`, `.is_valid()`, Variant `:=`, `sort()` value use) on generated code, only the tab check.
- Fix: `lintGdFunction(text, classFields)` flags a local `var`/`const` that shadows a class field. `writeSymbol` runs it on gdscript output with the fields read from the original file, so the existing API checks now apply to every generated function. A rejection feeds back to the coder for retry, same as other lint failures.
- Tests: 4 new (3 lint unit, 1 end-to-end: shadowing body rejected, retry with feedback, corrected body written). Also a 2-attempt API check end-to-end (`.sorted()` rejected, `sort()` written).
- Suite 163/163. v1 golden matches.
- Scope: generated function text only. It does not catch every semantic error (it's a targeted rule set, not a type checker).

## 2026-12-15 — languages list, live coder check, profile-path proposal
- Languages on v2 (registry `code/engine.ts`): go, python, typescript (ts/js), c (c/h/cpp/cc/hpp), gdscript (.gd, marker project.godot), bash (.sh, .bash, marker .git, last so generic .git never wins).
- Capabilities: all six have listSymbols, fastLint, check, scaffoldTest, secScan, test. Only gdscript has run and changeSignature; others return "not supported (not implemented)".
- Live coder check (throwaway fixture in bench/livecheck): `writeSymbol` end to end works (coder14-ext, 1 attempt, no escalation). The first spec produced wrong code: the coder declared local `health`/`max_health` with invented values, shadowing the class fields. It compiled, so the compile check does not catch semantic errors. The stricter spec (name the class fields, forbid local redeclaration) produced the correct body. Lesson: write specs that name the class members the function must use.
- Proposed (not applied, aeon-astra out of scope): make `PROFILE_PATH` a var overridable in scripts/save_manager.gd; point test_planet_picker.gd and test_planet_unlock.gd at user://test_tmp/profile.json and drop backup/restore.

## 2026-12-15 — v2 status check and aeon-astra test-isolation finding
- aeon-astra suite: 20/20 GDTEST_OK via headless run (`godot --script` per test). No failures.
- Finding (not changed, aeon-astra is out of scope): `test_planet_unlock.gd` and `test_planet_picker.gd` write the real `user://profile.json` (`PROFILE_PATH` is a hard const in `scripts/save_manager.gd`). They back up and restore it, so a crash mid-test would leave test data in the player's real profile. The current profile is genuine player data (12 wins, xp 1800) and was restored correctly. `test_save_slots.gd` already uses a temp dir.
- Fix needs a game-code change (overridable profile path, or a test-only path), which requires your approval.
- Still unverified: live coder calls (`code_write_symbol` end to end). Notes say coder14/32 benched only via the escalation bench.

## 2026-12-15 — read-only trial on aeon-astra; project detection fix
- Trial (read-only, git state checked before and after, unchanged): `listSymbols` game.gd 50 funcs; `checkProject` game.gd OK; `runProject` main scene 30 frames OK in 767 ms, no error lines.
- Bug found by the trial: `code_run` said "not supported for bash projects" on aeon-astra. Cause: the sh adapter's `.git` marker is generic and was checked before gdscript's `project.godot`. Any Godot project in git was misdetected, and shellcheck ran on `.gd` files.
- Fix: `code/engine.ts` ADAPTERS order puts `gdscriptAdapter` before `shAdapter`, so the generic `.git` marker is the last resort. Two tests added (git+Godot picks gdscript; bare git still picks bash). Extension routing unchanged.
- Suite 159/159. v1 golden matches.

## 2026-12-14 — rollback tests and phase 4 docs
- `tests/code-gdscript.test.mjs`: two rollback tests for `changeSignature`. (1) A post-write compile failure restores every touched file byte-for-byte. (2) CRLF line endings survive a rewrite.
- Mutation check: removing the revert from `changeSignature` makes the byte-for-byte test fail ("definition not restored"). Restoring it passes. The test guards the rollback.
- `skills/gdscript/SKILL.md`: new Tools section. Lists the `code_*` names for `.gd`, marks `gd_*` as legacy for aeon-astra, and says other languages return not supported. Validation now points to `code_check` and `code_run`, not a bare `godot --headless`, which opens the no-main-scene dialog.
- Not changed: `AGENTS.md` is generated by compile-ai-config from `~/.ai/` ("do not edit directly"). It has no tool list, so there was nothing to update. Edits belong in `~/.ai/`, which needs your go-ahead.
- Suite 157/157. v1 golden matches.

## 2026-12-14 — generic code_run and code_change_signature (phase 3b, Option B)
- `code/types.ts`: optional capabilities on `LanguageAdapter`: `run?` and `changeSignature?`. Absent means not supported. New types: `RunOptions`, `RunResult`, `CallEdit`, `SignatureChangeResult`.
- `code/engine.ts`: `runProject` and `changeSignature`. A language without the capability throws `code_run is not supported for <lang> projects (not implemented).` (or `code_change_signature ...`).
- `code/gdscript-adapter.ts` implements both:
  - `run`: main scene bounded by frames (clamped 1-3000), or a SceneTree script. Refuses up front with a clear message when `project.godot` has no `run/main_scene`, so Godot never opens its error dialog.
  - `changeSignature`: ported from v1 `gd_change_signature`, same safety order: scan callers, check arity before any write, apply `call_edits`, write, compile-check, revert every touched file together on failure. Preserves line endings.
- `extensions/code-tools.ts`: registers `code_run` and `code_change_signature` (generic names, Option B). Folded into `code-tools.ts`; no separate `gamedev-tools.ts`.
- v1 `gd_*` untouched. Golden snapshot still matches.
- Bugs caught by the real-Godot tests (fixed before merge):
  - Port of `findCalls` used a receiver lookbehind that excluded method calls (`stats.heal(`). Now matches v1 (`\b name`), and skips the `func name(` definition line.
  - A test ran the script-only fixture as a game, which triggered Godot's "no main scene" error dialog. Run now refuses fast; test projects set a main scene.
- Tests: `tests/code-capabilities.test.mjs` (not-supported path, 3); `tests/code-gdscript.test.mjs` run (5 + refusal 1) and changeSignature (4). Suite 155/155.
- Housekeeping: removed ~1,200 leftover `/tmp` test project dirs created by the test runs.

## 2026-12-14 — gdscript test runner (phase 3)
- `code/gdscript-adapter.ts`: `test()` now runs each `tests/test_*.gd` as its own headless Godot process. Same protocol as v1 `gd_e2e`: `GDTEST_OK` / `GDTEST_FAIL`. A script error, a timeout, or `GDTEST_OK` with a non-zero exit each count as a failure with a reason. Each run has a sandboxed `XDG_DATA_HOME`, so tests never touch real saves. `target` filters by filename.
- Returns real `passed` / `failed` / `timedOut` counts. The placeholder "not wired yet" result is gone.
- `tests/code-gdscript.test.mjs`: 7 new runner tests (pass/fail counts, OK-but-exit-non-zero, target filter, script error, hang watchdog, sandbox). Suite 143/143. Live check through `engine.testProject`: 1 pass, 1 fail, reason reported.
- Gap: `scaffoldTest` writes a `GDTEST_FAIL` stub, which `test()` will correctly report as a failure until it is filled in. Intended.

## 2026-12-14 — gdscript adapter (phase 2): code_* now covers .gd
- `code/gdscript-adapter.ts`: new adapter (`id: gdscript`, `.gd`, marker `project.godot`). listSymbols (top-level funcs, extends header), fastLint (tabs), check (headless harness, errors attributed per file), lint rules ported from v1 (Godot 4 API misuse, non-ASCII, `:=` on Variant), scaffoldTest, secScan (reports skipped, not clean).
- `code/engine.ts`: registered the adapter. Removed the hard `.gd` rejection, so `code_*` tools handle `.gd`. v1 `gd_*` tools unchanged.
- `tests/code-gdscript.test.mjs` (13 tests, 3 need godot). `tests/code-go.test.mjs`: the "rejects .gd" test now asserts `.gd` is routed to the adapter.
- `adapter.test()` was a placeholder here; wired in phase 3 (see next entry).
- Suite 136/136. v1 golden matches.

## 2026-12-14 — v1 gd_write_func escalation turned off
- `extensions/godot-tools.ts`: new `ESCALATION_ENABLED = false`. Off, `gd_write_func` runs only the default coder (`coder14-godot`). Set it to `true` to restore the coder32-ext retry. No other behaviour changed.
- `tests/godot-tools.test.mjs`: the two escalation tests that asserted a coder32 retry now assert no escalation (`escalated: false`, only `coder14-godot` is called). Coverage kept, behaviour flipped. Godot suite 51/51.
- Verified: full suite 123/123; v1 golden snapshot still matches (`bench/baseline`); bench loader still patches the escalation constant.

## 2026-12-14 — Phase 1: baseline freeze, test runner, escalation bench
- `bench/baseline/capture-v1.mjs`: golden snapshot of 11 deterministic v1 `gd_*` outputs on the fixture (`golden-v1/golden.json`). `--check` diffs a later run. Reproduces exactly on repeat. No v1 code changed.
- `tests/run.sh`: the one correct test command. `node --test tests/` returns 0 tests on Node 24 (dirs are not expanded). `godot-tools.test.mjs` header now points to `run.sh`. Suite 123/123.
- `bench/escalation/`: standalone escalation bench (10 tasks x 2 runs, escalation disabled by loading a patched copy of v1 in the bench only). Result: coder14-godot 19/20 (median 1.6s), coder32-ext 20/20 (median 4.9s). Weak evidence; see `bench/escalation/README.md`.
- Finding: v1 `godot-tools.ts` ignores `PI_GD_ESCALATION` (no such env var). Escalation is always on, to the hardcoded `CODER_ESCALATION_MODEL`. The earlier CHANGELOG/DECISIONS text does not say this.
- Finding: the 30-275s coder32 calls in `logs/local-routing.jsonl` are large specs or cold loads, not typical small tasks.

## 2026-11-15 — Driver retries log the failure
- `local-router.ts`: retry rows in `logs/local-routing.jsonl` now carry `failedModel`, `stopReason` and `error` (first 300 chars of pi's `errorMessage`). Earlier retry rows have `error: ""` and no cause.
- `local-router.ts`: every routing row (driver, sticky, retry) carries `session` from `ctx.sessionManager.getSessionId()`, so `gd-stats.mjs --session <id>` and session watches include driver turns. Rows written before this have no session.
- `gd-stats.mjs` has a "Driver retries" section: count by failed model, rows with error text, top error messages.
- `gd-stats.mjs` bug fixed: a log path given as the first argument was skipped (the `--session` index check was wrong when no session was given).
- Tests: `tests/local-router.test.mjs` (3), `tests/gd-stats.test.mjs` (3). Suite 59/59 (live check: `pi -p` row tagged with its session id). Live check: `pi -p --model local/auto` routed to qwen35-ext.

## 2026-11-14 — Design cards off by default, SceneTree autoload rule
- `gd_write_func` `card` is opt-in: set `PI_GD_CARDS=1`. Off, the parameter is left out of the schema and ignored. A/B (`/tmp/ab/card`, 10 tasks, 2 arms x 2 reps): no lift. Final ok was 9/10 in all four runs. Driver tokens not justified.
- `gd_write_func` description says to reach autoloads in SceneTree tests with `root.get_node_or_null("/root/Name")`, not by bare name.
- `sceneTreeHint`: a bare `add_child()` in a SceneTree script gets a hint to use `root.add_child()`.
- Autoload lint message now suggests only `root.get_node_or_null`; the `autoload()` scaffold helper is not mentioned.
- Tests: 52/52.

## 2026-11-14 — Coder default coder14-godot, per-spec escalation to coder32
- `CODER_MODEL` default is `coder14-godot`. Real-spec A/B (12 valid tasks) tied at 10/12; coder14 median ~11 s vs ~44 s.
- `gd_write_func` escalation: if the default coder fails a spec twice (lint retries included), one full retry runs on `CODER_ESCALATION_MODEL` (`coder32-ext`). No run-level switch.
- Outcome rows log `model` (last tried) and `escalated`; `attempts` counts all attempts across both models. `gd-stats.mjs` prints an `escalated` line.
- Tests: 50/50 (`godot-tools.test.mjs`, `guard.test.mjs`).
## 2026-11-06 — Coder failure logging, Godot 4 pre-checks
- Coder outcomes (`gd_write_func`, `gd_new_script`) log `attempts` on success and failure (success used to log `attempt`, so stats showed `?`), plus `errors`: one class per failed attempt (`lint`, `undeclared_identifier`, `missing_member`, `inferred_type`, `arity`, `parse`, `compile_other`, `other`).
- Coder calls log `promptChars`, `promptTokens` and `evalTokens` from Ollama, so local token use can be measured.
- `lintFunction` now rejects three Godot 4 pitfalls before Godot runs: `:=` on a dictionary key or `.get()`, `sorted()` (not an Array method), and `sort()` used as a value, and `.is_valid()` (not a Godot 4 method; use `is_instance_valid`). It also rejects `clamp`/`clampi`/`clampf` calls without exactly 3 arguments. Checked against the real Godot 4.7 parser. Subscripts on typed arrays are allowed, since they compile.
- Retry feedback names the closest known identifier for an undeclared name (edit distance or substring match over the file's declarations, autoloads and class names). Also lists the file's top-level vars, consts, signals and enums. Functions are not listed, since the nearby-functions rule already covers them.
- `gd-stats.mjs` shows error classes and token totals.
- Tests: 41/41 passing (`godot-tools.test.mjs`, `guard.test.mjs`).

## 2026-11-06 — Session IDs in logs, nearby context, free lint retries
- Routing and guard logs take the session ID from pi's `session_start` context (`ctx.sessionManager.getSessionId()`), not `PI_SESSION_ID`, which pi never sets. Falls back to the env var.
- `gd_write_func` on files over 400 lines sends the 2 functions either side of the target (or of `after_func`) as "Nearby functions", so the coder follows local style and helper names.
- Lint-only rejections in `gd_write_func` are free, up to `CODER_LINT_RETRIES` (2). They do not use up the 2 compile attempts. The extra tries are bounded, so no loop.
- Tests: 37/37 passing. Harness `pi` stub gained `on()`.

## 2026-11-06 — Local coder lint, test save sandbox
- Coder output lint (`lintFunction`, run in `extractFunction`): rejects a bodyless header, non-ASCII symbols outside strings (e.g. `→`), and space indentation before Godot runs. The coder gets the exact problem on its retry. Covers the bodyless (7) and `→` (3) compile failures seen in the cross-session review.
- `gd_e2e` runs each test with `XDG_DATA_HOME` set to a per-run temp folder, so `user://` writes never reach the real save folder (checked on Godot 4.7 Linux). Temp folder removed after each run. `gd_run` and `gd_check` unchanged.
- Tests: 35/35 passing (`godot-tools.test.mjs`, `guard.test.mjs`).

## 2026-11-06 — gd_change_signature
- `gd_change_signature` (new): replaces a function's parameter list and updates its call sites in one step. Every project call is counted against the new list (required and total, defaults count as optional). Calls that do not fit need a `call_edits` entry (file, line, new args). Then every touched file is compile-checked, and any failure reverts all files.
- Limit: the body is not rewritten. If the body uses a removed parameter, the compile check fails and nothing changes. Edit the body first (`gd_replace_func` with `spec`), then change the signature.
- Limit: a call is matched by name, so an unrelated method with the same name in another class is checked too. A mismatch there blocks the change, so review the reported sites.
- Tests: `godot-tools.test.mjs`, 31/31 passing across both files (5 new for this tool).

## 2026-11-06 — Process fixes from cross-session review
- Coder context: `gd_write_func` and `gd_new_script` now send the members (var, const, signal, enum, func signatures) of every project `class_name` the spec or function mentions (`classContext`, capped at 30 lines per class). Stops invented fields and wrong call arity.
- Compile check imports once and retries when a file reports `not declared in the current scope`. A new `class_name` is not registered until `godot --import` runs, so valid code was failing. Confirmed on a `/tmp` project: fails before import, passes after.
- Guard rule 1b: `write`/`edit` may go to the OS temp dir (`/tmp`) for non-`.gd` files outside the working directory. `.gd` files and other outside paths stay blocked.
- Guard message: a blind overwrite now says to `read` first, then `edit`.
- `source` gate message (`gd_replace_func`, `gd_insert_func`) leads with the default (`spec`) and says when `stateful: true` applies.
- Tests: `godot-tools.test.mjs` and `guard.test.mjs`, 26/26 passing (4 new).

## 2026-11-06 — Bash guard, compaction threshold
- `guard.ts` rule 4: bash may not write to or delete a `.gd` file inside a Godot project (redirects `>`/`>>`, `rm`, `mv`, `cp` destination, `tee`, `truncate`, `sed -i`). Reads still allowed. Blocks logged as `role: "guard"`, tool `bash`. Tests: `tests/guard.test.mjs` (4 tests).
- `settings.json`: `compaction.modelOverrides` for Haiku `reserveTokens` 925000 -> 910000, matching the 2026-11-05 intent (compaction near 90k tokens on a 1M window). Window size assumed, not read from config.

## 2026-11-06 — Godot tool reliability: tests, stats, scaffold
- `gd_e2e`: a test that never reaches `quit()` is reported as HANG (separate from FAIL, after 120s). Failed checks show their first lines in the report. A runtime script error or a non-zero exit fails the test even if `GDTEST_OK` printed (found by a test that printed OK after a script error).
- `gd_e2e` watches Godot output live and kills the run on the first `SCRIPT ERROR` or `Parse Error`, reporting `script error: ...` at once. Before, a script error in `_init` left Godot running until the 120s HANG.
- `gd_new_test` template has a 60s watchdog: a stalled test fails with `watchdog: no result after 60s` instead of hanging into the 120s `gd_e2e` HANG.
- `gd_new_test` (new): scaffolds `tests/test_<name>.gd` from a SceneTree template with one stub per check label. Stubs fail until filled in, so a half-written test never passes.
- `gd_new_script`: accepts `spec` as well as `source`. Local coder writes the whole file with retries; a file that does not compile is removed.
- Guard blocks are logged (`role: "guard"`). Every Haiku-facing Godot tool call is logged (`role: "call"`, tool, ms, ok). Coder model is overridable with `PI_CODER_MODEL`.
- `gd_insert_func` `source` now needs `stateful: true`, same as `gd_replace_func`.
- `scripts/gd-stats.mjs` (new): summarises the routing log (calls, coder success, guard blocks, e2e hangs). `--session <id>` filters.
- Tests: `tests/godot-tools.test.mjs` (18 tests, run `node --test --experimental-strip-types tests/godot-tools.test.mjs`) with a stub pi API and a fixture project under `tests/fixture/`. The coder is mocked. Live: coder14-godot passed 5/5 on the bench (`scripts/bench-coder.mjs`, one run); coder32-ext not yet benched.
- Env overrides for tests: `PI_AGENT_LOG_DIR`, `PI_E2E_TIMEOUT_MS`.

## 2026-11-06 — Godot write guard, gd_new_script, gd_insert_var, spec-first routing
- `guard.ts`: rule 3 now blocks write/edit on any `.gd` file inside a Godot project, including new files (was: existing files only). `isGodotScript` walks up from the target to find `project.godot`.
- `godot-tools.ts`: new `gd_new_script` (fails if the file exists; deletes it again on compile failure) and `gd_insert_var` (one class-level declaration; duplicate-name check; revert on compile failure).
- `gd_replace_func`: `source` now also needs `stateful: true`, so the local coder (`spec`) is the default path.
- Routing log (`logs/local-routing.jsonl`): `source` entries record tool and file; coder outcomes record tool.
- `gd_e2e` description: tests must write only to a temp path, never the real save files. Test files in aeon-astra not yet updated.
- Fix: the coder's replace path was rejected by the new `stateful` gate (regression from the entry above). `gd_write_func` now passes `stateful: true` to its internal replace call. Found in session 01a1ae82 (`gd_write_func` for `_init` failed twice).
- Tested with a stub pi against a `/tmp` Godot project: insert_var, new_script (ok/bad/exists), source gate, guard detection. Not yet tested with a live coder call.

## 2026-11-05 — gd_replace_func delegates to local coder (option B)
- `extensions/godot-tools.ts`: `gd_replace_func` takes `spec` (default; calls `gd_write_func` so the local coder writes the body). `source` is now optional and only for stateful logic Haiku writes itself.
- `guard.ts` already blocks direct edit/write on `.gd` files, so code bodies go through gd_* tools.
- Not yet tested with a live coder call. Extension load verified with `pi -p`.

## 2026-11-05 — Godot project override
- `extensions/godot-tools.ts`: `projectRootFrom` honours `GODOT_PROJECT=/path/to/project` before walking up from cwd. Fixes Godot tools failing with "No project.godot found" when pi's cwd is outside the project. Error text now names the override. Unit-checked the helper with node; the file is not type-checked (no tsc installed). Backup: `/tmp/godot-tools.before-cwd.ts`.

## 2026-11-05 — cleanup
- Deleted `extensions-disabled/` (local-error-recovery.ts, local-runtime-guard.ts, local-tool-bridge.ts). Disabled, unreferenced. Runtime guard pointed at a missing `/pi/agent/state` path.
- Deleted `extensions/local-auto-stats.ts`. Never produced its `logs/auto-stats.jsonl`. Helper logic was broken.
- Backup of both: `/tmp/pi-agent-cleanup-20261105-113242`

## 2026-11-05 — cloud driver, compaction, edit gate
- `settings.json`: `compaction.modelOverrides["openrouter/anthropic/claude-haiku-5.5"].reserveTokens = 910000`. Auto-compacts near 90k prompt tokens, under Haiku's 100k price tier (5x above it).
- `extensions/guard.ts`: `edit` on an existing `.gd` file in a Godot project is now blocked, same as `write`. Previously 491 `edit` calls on `.gd` skipped the compile check.
- `extensions/local-router.ts`: `local/auto` driver is now read from `local-auto.json` (default: OpenRouter Haiku-5.5). Mid-turn requests stick to the model that answered. A failed driver request retries on the fallback (`ollama/qwen35-ext`). Route log now shows role (driver / sticky / fallback).
- New `local-auto.json`: `driver` and `fallback` config. Read on every route, so no /reload needed.
- Backups of the pre-change files: `/tmp/pi-agent-change-20261105-113712`

## 2026-11-05 — prompt cache fix, bash output cap
- `extensions/task-state.ts`: the reminder is no longer appended to every request (it broke the prompt cache: reads froze at ~8.5k tokens while writes grew every turn). It now comes back in the `task_state` tool result, which is stable history, and is re-sent once after compaction (`session_compact`, `nextTurn`). Verified: cache reads grow turn over turn with an active task (8.5k → 13.9k in a 9-turn test). Compaction re-send not yet tested live.
- `extensions/bash-output-cap.ts` (new): bash output over 8,000 chars keeps the first and last 3,500 with a notice. Unit-tested; not yet hit in a live run.
- Backups of pre-change task-state.ts: `/tmp/pi-agent-fix-20261105-150202`

## 2026-11-05 — coder outcome logging
- `extensions/godot-tools.ts`: `gd_write_func` now logs each final result to `logs/local-routing.jsonl` as `{role:"coder", outcome:true, ok, attempt|attempts, file, func}`. Previously only call timing was logged, so coder success rate was unknown. Takes effect on next pi start.
- `settings.json`: default model is now `local/auto` (driver Haiku 5.5, fallback qwen35-ext). Verified with `pi -p`: request logged as driver Haiku.
- `settings.json`: Haiku compaction trigger 90k → 75k (`reserveTokens` 925000 on a 1M window).
- `extensions/godot-tools.ts`: coder model `coder14-godot` → `coder32-ext`. Bench (4 samples × 8 stateless GDScript tasks, compile + behaviour tests): coder32-ext 28/28 on stateless tasks, coder14-godot 24/28. Both 0/8 on the stateful "died signal only on transition" task.
- `extensions/godot-tools.ts`: `gd_write_func` is the preferred path for stateless functions. `gd_replace_func` is for stateful logic, one-line edits, and fallback after a coder failure. Coder system prompt gained Godot 4.7 API notes (no `sorted()`/`join()`/`has_method()` on Array; bound-clamp guidance).
- `extensions/godot-tools.ts`: `gd_write_func` success result includes the written function source, so the driver can review logic a compile check cannot catch.
- Backups: `/tmp/coder-bench/godot-tools.before.ts`, `/tmp/coder-bench/settings.before.json`. Bench: `/tmp/coder-bench/`.

## 2026-11-14 — coder default back to coder14-godot
- `extensions/godot-tools.ts`: `CODER_MODEL` default `coder32-ext` → `coder14-godot`. Real-spec A/B (12 valid tasks, `/tmp/ab`): both 10/12, coder14 median ~11 s vs coder32 ~44 s. Same two tasks failed on both. Override with `PI_CODER_MODEL`.

## 2026-12-15 — web-guard DNS and redirect hardening, api-call encoded traversal
- `extensions/web-guard.ts`: new `resolvesToBlockedAddress` resolves hostnames and blocks any loopback, private, or local address (DNS rebinding). `checkUrl` runs it after the scheme check, skipping literal IPs. Takes an optional injectable `lookup`. Lookup failures fail open to the fetch.
- `extensions/web-guard.ts`: robots.txt fetch uses `redirect: "error"`. A redirect counts as unreachable (no restrictions).
- `extensions/api-call.ts`: `buildUrl` percent-decodes each path segment. Rejects decoded `..`, encoded `/` or `\`, and malformed encoding.
- Tests: `tests/web-guard.test.mjs` and `tests/api-call.test.mjs` cover the above with stubbed lookup and fetch. Suite: 215 → 227 passing.
