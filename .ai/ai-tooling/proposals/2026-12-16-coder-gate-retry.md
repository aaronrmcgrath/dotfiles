# Proposals: coder gate and retry policy

Status: Proposals 1 and 2 APPLIED. Proposal 3 removed.

Evidence: session 01a27ae1 (tackboard), via `pi-session show 01a27ae1 --json`.
All numbers are counted from session logs. Classes are heuristic (matched on message text).

## Evidence

| Signal | Value |
|---|---|
| Coder attempts | 292 (188 ok, 104 failed, 64% success) |
| `coder_gave_up` errors | 81 of 166 total errors |
| `code_patch_symbol` gate-block rate | 11 / 67 = 16.4% |
| Longest same-file coder retry chain | 3 |
| Top failing files | `internal/module/journal/store.go` (12), `internal/server/server.go` (10), `internal/module/rss/store.go` (10) |

## Proposal 1: Raise or relax the `code_patch_symbol` line gate

- Problem: 11 gate blocks, each reading "N changed lines > 5 … use code_write_symbol". Each block costs one wasted round-trip, then a retry through the slower coder.
- Option A: raise the threshold from 5 to about 15 changed lines.
- Option B: allow inserts up to about 15 lines, keep the 5-line limit for replacements.
- Risk: larger patches skip the coder's lint/compile check on the replaced span. `code_patch_symbol` still runs verification and reverts on failure, so the exposure is limited to patches that pass verification but are larger than we'd like.
- Recommendation: Option B only. Inserts are the most common block ("inserting 48 lines"). Replacements keep the strict limit.
- Applied: `~/.pi/agent/code/engine.ts` insert gate changed from 5 to 15 lines, and tool descriptions in `engine.ts` and `extensions/code-tools.ts` updated to match.
- Required with Option B: run `code_test` after each insert. Compile and lint do not catch logic bugs, and tests are the only logic gate.
- Verify after: re-run `pi-session show` on the next long session and compare the gate-block rate. Target: under 5%.
- Confidence: 7/10 that this cuts round-trips. Less sure it's safe without a sample of what the larger patches did.

## Proposal 2: Fail-fast to plain edit after 2 coder failures on the same file

- Problem: the longest retry chain is 3, and `coder_gave_up` is 81. Repeated coder attempts on the same file burn time. Coder seconds are about 92% of tool time.
- Option: after 2 consecutive `coder_gave_up` results on one file, the guard blocks further `code_*` writes to that file for this session and points to `edit`/`write` (or to the user).
- Risk: a plain edit has no coder lint gate for that file. The `.go` and `.gd` guards still apply, so `edit` on a Go source is still blocked, and this proposal would only be a fallback when the guard allows it.
- Recommendation: do not auto-fall back to `edit` for Go or GDScript. Instead, surface a clear "coder gave up twice on X, decide how to proceed" message. This keeps the lint gate intact and puts the decision with you.
- Verify after: `longest_coder_retry_chain` should stay at 2 or below, and `seconds_per_coder_success` should drop.
- Confidence: 6/10 on the time saving. The safety reasoning is clearer than the speed gain.
- Applied: `~/.pi/agent/code/engine.ts` now counts coder failures per file. From the second failure on the same file, the error adds a notice to decide how to proceed instead of retrying. Nothing is blocked. Startup contract: 14/14 pass.
- Verify after: `longest_coder_retry_chain` should stay at 2 or below.

## Not proposed

- Lint relaxation for `template.HTML` (the tackboard `SummaryHTML` case). Still requires a human-approved one-off, not a config change.

## Decision needed

- [x] Proposal 2: message-only (applied)
- [x] Proposal 1: Option B (applied: inserts <=15 lines; replacements stay <=5)
