# Decisions: pi local tools

## Card feature (gd_write_func `card`)

- Decision (2026-11-14): off by default. Opt in with `PI_GD_CARDS=1`. Code kept.
- Why: A/B on 10 real specs, 2 arms x 2 reps. No lift: final ok matched in every run, and the card arm was not better. Extra driver tokens not justified.
- Off means the `card` parameter is left out of the schema and ignored at runtime. The description does not mention cards.
- Revisit only if gd-stats shows a clear with-card gain on real use (`node ~/.pi/agent/scripts/gd-stats.mjs`, `card:` line).

## Routing and models (2026-11-14)

- Non-routed sessions stay on `anthropic/claude-haiku-5.5` (`settings.json` `defaultModel`). Locked for now.
- Routed driver: `ollama/qwen35-ext` (`local-auto.json`). Fallback: Haiku 5.5. A failed driver request retries on Haiku (`local-router.ts`). *(Updated in `local-auto.json`: driver is now `openrouter/anthropic/claude-haiku-5.5` with `ollama/qwen35-ext` as fallback.)*
- Driver check (2026-11-14): live `pi -p --model local/auto` routed to `ollama/qwen35-ext` and answered. Ollama loaded it at 131072 context, fully on GPU.
- Driver history: 27 failed turns out of 5242 (0.5%). Failures were timeouts, streams ending without finish_reason, and aborts, mostly Oct 15–21 (20 on Oct 21 alone). Revisit if fallback rows (`reason: "retry"`) climb in `logs/local-routing.jsonl`.
- Haiku compaction: window is 1M. `reserveTokens` 910000 gives a ~90k trigger, verified in session compaction events (Nov 6 onward). Kept as is.
- Coder default: `coder32-ext` (Nov 5 bench, 28/28 vs 24/28). Real-spec A/B on 2026-11-14 tied at 10/12 each, with coder14-godot about 4x faster. Pending a decision, not changed.
- Coder default switched to `coder14-godot` (2026-11-14, Aaron's call). Per-spec escalation to `coder32-ext` is built (2026-11-14): if coder14 fails a spec twice, one full retry runs on coder32. No run-level switch, since the hard specs failed on both models. Outcome rows log `escalated`; `gd-stats.mjs` counts them.

## Escalation to coder32-ext (2026-12-14, superseded)

- Evidence: standalone bench (`bench/escalation/README.md`): coder14 19/20, coder32 20/20, coder32 ~3x slower (median 4.9s vs 1.6s). One rescue event. Sample too small to call it.
- Superseded by "Escalation policy (2026-12-14, decided)" below.


## Escalation policy (2026-12-14, decided)

- gamedev-tools (new, Godot 4): escalation OFF by default. Opt in with `PI_GD_ESCALATION=coder32-ext`.
- v2 code tools (go/py/ts/c/sh, `code/`): OFF by default (`PI_WEB_CODER_ESCALATION`). Unchanged.
- v1 godot-tools (`gd_*`, legacy, game dev): escalation OFF (2026-12-14, Aaron's call). Set by `ESCALATION_ENABLED = false` in `godot-tools.ts`. Re-enable by setting it to `true`.
- Reason: spill measured (coder32 ~6 tok/s vs coder14 ~31 on 100% GPU, `ollama ps` 36/64 CPU/GPU). Bench shows no clear quality gain for coder32 at this sample size.

## code_* routes .gd to the gdscript adapter (2026-12-14, decided)

- The hard rejection of .gd in `code/engine.ts` is removed. `code_*` tools now handle `.gd` through `code/gdscript-adapter.ts`.
- v1 `gd_*` tools are unchanged and still the Godot path for aeon-astra. Both toolsets coexist.
- Why: the generic toolset should cover Godot without duplicating the engine. Porting, not migrating: v1 is not touched.
- Tests: the old "reject .gd" test now asserts routing to the adapter.

## Generic capabilities on the language adapter (2026-12-14, decided, Option B)

- Godot-only features are not a separate `gamedev-tools.ts`. They are optional capabilities on `LanguageAdapter` (`run?`, `changeSignature?`), exposed as generic tools `code_run` and `code_change_signature`.
- A language or project without a capability returns an explicit "not supported (not implemented)" error. It never silently does nothing.
- Why: keeps the toolset agnostic. Go could get `run` later via `go run`, and Unity could implement the same interface.
- v1 `gd_*` is unchanged. Its `gd_change_signature` and `gd_run` remain separate copies on purpose, until v1 is retired by choice.
- Onboarding: see `code/ADDING_A_LANGUAGE.md` and `scripts/new-language.mjs` for adding new languages, stacks, or optional capabilities.


## web-guard DNS rebinding (2026-12-15, decided: accept risk)

- `resolvesToBlockedAddress` fails open on lookup errors. A name that resolves public at check time and private at fetch time is not caught by web-guard.
- Why: low risk for a personal local setup. Closing it needs pinned-IP fetching, a larger change.
- Fetch-time enforcement is left to pi-web-access. Not verified yet. Revisit if the threat model changes or api-call hits internal hosts.


## API secrets, methods, and api_manage (2026-12-17)

- Keychain first. `auth.keychain` is the preferred secret source, read by `secret-tool lookup` via `execFile`. `envVar` is a fallback. Config stores pointers only. Why: keys stay out of the environment and out of files.
- DELETE not implemented. Refused in `api_call` before any request, and at add time in `api_manage`. Why: a destructive verb needs its own confirm and scope design first.
- OAuth is metadata only. `api_manage` stores `oauth` fields and validates them. Nothing runs the flow. Why: a token flow needs a redirect listener and token storage that do not exist yet.
- Secret-looking values are refused in any `api_manage` field, including `notes`. Why: stops keys leaking into the allowlist file. The 32-character rule can also reject long URL segments. That is accepted.
- `api_manage` writes atomically with mode 0600. Add and remove need an interactive confirm and refuse without UI. Why: a model must not change API access silently.

## Extension startup contract

- Helper modules go in `~/.pi/agent/lib/`, never top-level `extensions/*.ts`. Why: pi auto-loads every top-level `extensions/*.ts` and `*/index.ts`. A helper with no default export, or one that throws on registration, stops pi from starting. `lib/api-secrets.ts` was moved there for this reason.
- After editing anything under `extensions/`, run `node ~/.pi/agent/scripts/check-extensions.mjs` (about 0.1s) or `tests/run.sh`. Why: the check mirrors pi's discovery. It imports each file, asserts `default` is a function, and runs it against a stub API. It prints the failing file and reason, and exits 1.
- Recovery escape hatch: `pi -ne` starts pi without extensions. Use it when a bad extension stops startup, then fix or remove the file. Why: it lets you reach a working pi without deleting anything.
- The check maps `typebox` and `@earendil-works/pi-coding-agent` to `tests/stubs/`, since pi's loader supplies them at runtime. Why: it lets extensions load outside pi. Real pi API behaviour is not tested here.

## Automatic revert for extensions/ edits

- `write` and `edit` on a top-level `extensions/*.ts|js` or `extensions/*/index.ts|js` are checked after the tool runs. The guard snapshots the file in `tool_call` and runs `scripts/check-extensions.mjs` in `tool_result`. If the check fails, the file is restored, or a new file is deleted, and the model gets a `[REVERTED]` result with the checker's reason. Why: a bad edit must not leave pi unable to start. Other paths are not checked.
- The check is skipped when the tool itself errored. Why: nothing was written in that case.
- A check that exceeds 5s counts as failure, and the file is reverted. Why: a hung checker must not block pi or leave a suspect edit in place.
- `bash` may not write or delete a pi extension entry: redirects, rm, mv, cp, tee, sed -i, and inline runners (python/node/perl/ruby) that name an `extensions/*.ts|js` file. Why: a shell write skips the check and revert. Read-only use (ls, rg, cat) and `node scripts/check-extensions.mjs` or `node --test` stay allowed. Known limit: a script that builds its path at runtime can still write, and this is a heuristic, not a sandbox.

## Godot writes route to code_* (2026-12-16)

- Decision: the `.gd` write/edit/bash-write block messages in `extensions/guard.ts` point to `code_*` (agnostic engine, GDScript adapter registered).
- `gd_*` (`extensions/godot-tools.ts`) is deprecated and kept as a fallback if `code_*` does not work for a task. Not removed.
- Reason: `code_*` covers `.gd` through `code/gdscript-adapter.ts`, so Godot should not need a separate tool family.
