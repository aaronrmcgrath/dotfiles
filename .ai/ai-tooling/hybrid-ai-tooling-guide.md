# Hybrid Cloud/Local Agent Harness Blueprint

A reusable architecture guide for building **deterministic, token-efficient, hybrid cloud/local coding workflows** in `pi` (or any extensible agent harness). Validated on a production Godot 4 workflow and transferable to any language/runtime (TypeScript, PHP/Laravel, Python, C#, Rust, etc.).

---

## 1. Core Architecture: "Cloud QB, Local Hands, Deterministic Rails"

Split responsibilities across three layers instead of asking one model to do everything via raw `read`/`edit`/`bash`:

| Layer | Role | Examples |
|---|---|---|
| **1. Deterministic Tools** | Zero-LLM reads, structural edits, compile/type checks, test runners | Outline reader, single-function reader, member insert/edit, function delete, signature refactor, compile check, sandboxed parallel test runner |
| **2. Local Coder (GPU)** | Bulk implementation inside narrow, compile-verified boundaries | Write/rewrite one function or scaffolded file from a plain-language spec + local context, with automatic lint + compile + retry + revert |
| **3. Cloud "Quarterback" (QB)** | Planning, architecture, debugging, reviewing diffs, running tests | Cheap/fast cloud model (`haiku`, `gemini-neon`, etc.) routed via a virtual router; never burns tokens rewriting boilerplate or whole files |

**Why it works**: Deterministic tools eliminate syntax/formatting drift and cut context size; the local coder absorbs repetitive code generation at $0/token; the cloud QB stays focused on high-leverage reasoning.

---

## 2. Design Principles (Lessons Learned from Real Failure Modes)

1. **Every mutation compiles and auto-reverts on failure.**
   Never allow raw `write`/`edit` on source files that have a fast compiler/parser. If an edit fails verification, restore the previous file immediately and return the exact compiler error.
2. **Scope reads and writes to the symbol level (function / class member).**
   - Provide `list_symbols` (file header + members + function signatures with line ranges) and `read_symbol` (exact lines with 1-based numbers).
   - Cuts full-file `read` calls roughly in half and prevents context bloat.
3. **Never trust prompt instructions alone—back critical rules with narrow tool guards.**
   Real failure modes caught in production and the guards that stopped them:
   - *Blind whole-file overwrites* → Block `write` on existing unread files; block `write`/`edit` on compiler-checked source extensions.
   - *Shell escape hatches* → Block redirects (`>`, `>>`), `sed -i`, `rm`/`mv`/`cp`, and inline script runners (`python`/`node`/`perl`/`ruby`) targeting protected source files in `bash`.
   - *Destructive git resets* → Block `git checkout`/`restore`/`reset`/`clean`/`stash` inside the project (allow read-only `status`/`diff`/`log`/`stash list`).
   - *Unbounded CLI hangs* → Block raw runtime CLI calls (e.g. `godot`, `pytest`, `artisan`) in `bash` when a bounded tool with a timeout/watchdog exists.
   - *Silent function truncation* → Add a **shrink-guard** on direct replace tools: refuse replacing a ≥20-line function with something >50% shorter unless `allow_shrink: true` is passed.
4. **Enforce hybrid delegation structurally, not just by suggestion.**
   - If the cloud QB has an unrestricted direct-write tool, it will quietly bypass the local coder ~65% of the time.
   - Fix: make `write_func` (local coder) the default for **all** function writes (pure *and* stateful), and gate the direct-source fallback (`patch_func`) in hybrid mode to **≤5 changed lines** OR **fallback after `write_func` failed on that `(file, symbol)` in the current session**. Keep `patch_func` unrestricted in `cloud` mode.
5. **Sandbox and parallelize verification.**
   - Isolate per-test writable state (e.g. per-process temp `XDG_DATA_HOME` / temp DB / temp dir) so tests never touch real user data and never race each other.
   - Run suites with a bounded worker pool (e.g. concurrency 4) + hard timeout + self-failing watchdog so a stalled test reports `FAIL` or `HANG`, never freezing the session.
   - Cache `(abs_path, mtimeMs)` for already-verified files to skip redundant baseline checks.

---

## 3. Seamless Mode Routing (`local` / `hybrid` / `cloud`)

Use a single **virtual model** (e.g. `local/auto`) as the harness default, backed by a tiny JSON state file read on every turn:

```json
{
  "mode": "hybrid",
  "driver": { "provider": "openrouter", "id": "anthropic/claude-haiku-5.5" },
  "fallback": { "provider": "ollama", "id": "qwen35-ext" },
  "coder": true,
  "aliases": {
    "haiku": { "provider": "openrouter", "id": "anthropic/claude-haiku-5.5" },
    "neon": { "provider": "openrouter", "id": "~google/gemini-neon-latest" },
    "qwen": { "provider": "ollama", "id": "qwen35-ext" }
  }
}
```

Expose a `/mode [local|hybrid|cloud] [model_or_alias]` command (with interactive modal pickers when args are omitted):
- **`/mode local`**: `driver = local LLM`, `fallback = cheap cloud`, `coder = true`.
- **`/mode hybrid [model]`**: `driver = cloud QB (default cheap)`, `fallback = local LLM`, `coder = true`.
- **`/mode cloud [model]`**: `driver = cloud model`, `fallback = local LLM`, `coder = false` (direct patch tools unlocked).

**Cost safety guard**: Set the virtual router (`local/auto`) as the default model in global settings, and hook `model_select` to warn if a session switches directly to an expensive tier (`opus`/`fable`) outside the router. *(One accidental 19-turn detour onto a flagship model accounted for 83% of a 100-turn session's cost.)*

---

## 4. Local Model & VRAM Hygiene

- **Verify GPU placement first**: Always check `ollama ps` (or runtime telemetry). A stray systemd env override (`ROCR_VISIBLE_DEVICES=-1`, `HIP_VISIBLE_DEVICES=-1`, `CUDA_VISIBLE_DEVICES=-1`) can silently push models to 100% CPU.
- **Cap context to fit VRAM without swapping**: On 16 GB VRAM, cap the local driver at ~32k ctx (`maxTokens: 8192`) and the dedicated coder at ~16k ctx (`maxTokens: 8192`). Keep `num_ctx` synced between the local runtime Modelfile and harness `models.json`.
- **Minimize model swaps**: In `/mode hybrid`, only the coder model runs locally, so it stays pinned at 100% GPU with zero swap latency.
- **Deterministic lint before compile**: Reject common local-model quirks (space vs tab indentation, bodyless stubs, non-ASCII punctuation, known API pitfalls) in <5 ms before paying for a compile check, and give those free lint retries.

---

## 5. Observability & Continuous Tuning

Log every routing decision, tool call, local coder outcome, guard block, and test run as one-line JSONL rows tagged with `session`:

```json
{"ts":"...","session":"...","role":"call","tool":"gd_write_func","ms":15400,"ok":true}
{"ts":"...","session":"...","role":"coder","model":"coder14-godot","outcome":true,"ok":true,"attempts":1}
{"ts":"...","session":"...","role":"guard","tool":"bash","reason":"..."}
{"ts":"...","session":"...","role":"e2e","test":"test_save_slots","ok":true,"hung":false,"ms":306}
```

Pair the log with a single stats CLI (`stats.mjs --session <id>`) that joins routing logs with the session transcript to print:
1. Tool call counts, pass rates, and median latency.
2. Local coder first-attempt success rate, retry/escalation counts, and token counts.
3. Guard blocks (high blocks = missing tool or unclear description; near-zero blocks = healthy friction).
4. Test pass/fail/hang counts and full-suite wall time.
5. **Exact spend per model per session** (`turns`, `$cost`, `input`/`output`/`cacheRead`/`cacheWrite`).

---

## 6. Checklist for Adapting This to a New Stack

When building this workflow for another ecosystem (e.g., TypeScript/Node, Laravel/PHP, Python, Unity/C#):

1. **Pick the fast verifier**: What compiles/typechecks one file in <500 ms? (`tsc --noEmit`, `php -l` / `phpstan`, `ruff` + `pyright`, `dotnet build`, `godot --headless`).
2. **Define the symbol boundary**: Use regex/AST (or tree-sitter) to locate top-level functions/methods and class properties cleanly.
3. **Implement the minimal deterministic toolset**:
   - `list_symbols`, `read_symbol`
   - `insert_member`, `edit_member`, `delete_symbol`
   - `write_symbol` (local coder + lint + verify + retry + revert)
   - `patch_symbol` (direct fallback with shrink-guard + ≤5-line hybrid gate)
   - `check` (compile/lint), `test` (sandboxed, parallel, timeout + watchdog)
4. **Add the 5 core guards**: project-root containment, unread-overwrite block, protected-source `write`/`edit`/`bash` block, destructive-`git` block, raw-runtime-CLI block.
5. **Wire `local/auto` + `/mode`** with safe cheap defaults and an expensive-model warning.
6. **Write unit tests for every tool and guard** (using temp fixture projects), then audit your first real session with `stats.mjs` and tighten based on observed friction.

---

## Reference Benchmarks (Observed in Production)

From a 107-turn hybrid session (`gemini-neon-latest` QB + local `coder14-godot` on RX 9060 XT 16 GB):
- Local coder (`write_func`): **97% pass rate (28/29)**, **93% first-attempt**, median **15.4 s**.
- Deterministic tools (`read_func`, `list_funcs`, `insert_var`, `edit_var`, `delete_func`, `check`): **99% pass rate**, **1–637 ms** median.
- Sandboxed parallel test runner (concurrency 4): **243 runs, 0 hangs**, full 20-test suite cut from **14.7 s → 8.3 s**.
- Guard friction: **1 block** across 107 turns.
- Total cloud cost: **$2.84** (~$0.026/turn with prompt caching; vs ~$0.17/turn on flagship models or ~$0.001/turn on Haiku).
