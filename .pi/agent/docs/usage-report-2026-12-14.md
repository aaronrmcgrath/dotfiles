# Token Usage, Local AI Savings & Tooling Review (2026-12-14)

**Window:** 2026-12-14 05:00 CST – 22:18 CST (~17.3 hours)  
**Scope:** 19 active pi session files in `~/.pi/agent/sessions/`

---

## 1. Cloud Usage & Cost (Exact from Session Logs)

| Metric | Value |
|---|---|
| **Total cloud tokens** | **65,504,974** (480,517 in · 484,601 out · 61,840,570 cacheRead · 2,699,286 cacheWrite) |
| **Total cloud turns** | **866** |
| **Total cost since 5am CST** | **$6.0256** |
| **Average cost per token (blended)** | **$0.000000092 / token** (**$0.0920 / 1M tokens**) |
| **Top cloud model** | `openrouter/anthropic/claude-haiku-5.5` (751 turns · 62.63M tokens · $3.3318) |

| Cloud Model | Turns | Total Tokens | Cost | Blended $/1M |
|---|---:|---:|---:|---:|
| `openrouter/anthropic/claude-haiku-5.5` | 751 | 62,632,056 | $3.3318 | $0.0532 |
| `openrouter/~google/gemini-neon-latest` | 115 | 2,872,918 | $2.6938 | $0.9377 |

---

## 2. Local AI Usage (Exact from Session Logs)

| Metric | Value |
|---|---|
| **Total direct local tokens** | **4,188,884** (436,511 in · 29,864 out · 3,722,509 cacheRead) |
| **Total local turns** | **172** |
| **Local share of all turns / tokens** | **16.6% of turns** · **6.0% of total tokens** |
| **Top local AI model** | `ollama/qwen35-ext` (165 turns · 4,132,979 tokens) |
| **Local GPU coder (via tools)** | `coder14-ext` — 56 spec-based calls (**35 succeeded / 21 failed = 62.5%**), generating ~30.7 KB (~7,686 tokens) of code |

| Local Model | Turns | Total Tokens | Cost |
|---|---:|---:|---:|
| `ollama/qwen35-ext` | 165 | 4,132,979 | $0.00 |
| `ollama/qwen2.5-coder:14b` | 7 | 55,905 | $0.00 |

---

## 3. Top Tools (All Sessions)

| Tool | Total Calls | Cloud | Local |
|---|---:|---:|---:|
| `bash` | **653** | 527 | 126 |
| `edit` | **60** | 59 | 1 |
| `code_write_symbol` | **49** | 43 | 6 |
| `read` | **38** | 32 | 6 |
| `code_new_file` | **29** | 28 | 1 |
| `write` | **28** | 24 | 4 |
| `code_test` | **20** | 13 | 7 |
| `web_search` | **16** | 12 | 4 |

- **Top tool overall:** `bash` (653 calls, 68% of all tool calls, 566 KB returned)
- **Top custom/specialized tool:** `code_write_symbol` (49 calls)

---

## 4. Conservative Savings Estimate (Low-End)

| Source | Estimated Tokens Saved | Low-End $ Saved | Basis / Assumptions |
|---|---:|---:|---|
| **Direct Ollama sessions** (`qwen35-ext` + `qwen2.5-coder:14b`) | **4,188,884** | **$0.22 – $0.39** | $0.22 at Haiku 5.5 blended rate ($0.0532/1M); $0.39 at overall cloud blended rate ($0.0920/1M). (Would be ~$3.93 if priced at Gemini Neon's $0.9377/1M.) |
| **Local GPU coder tools** (`code_write_symbol`, `gd_write_func`, `code_new_file` w/ `spec`) | **~3,000 – 7,000** (net cloud output) | **$0.01 – $0.05** | 25 successful cloud-initiated calls generated ~6,933 tokens from ~3,950 spec tokens; 21 failed/retried calls offset part of this via cloud retry turns. |
| **Targeted AST/symbol tools** (`code_list_symbols`, `code_read_symbol`, `gd_list_funcs`, `code_patch_symbol`, `gd_edit_var`) | **~15,000 – 40,000** (avoided full-file reads/edits) | **$0.01 – $0.04** | ~15 targeted symbol reads/lists + ~18 surgical symbol/var edits instead of full-file reads/rewrites. |
| **Total Conservative Estimate** | **~4.21M – 4.24M tokens** | **~$0.24 – $0.48** | **Low-end floor: ~$0.24** |

---

## 5. Key Observations

1. **Cost is concentrated in model choice, not token volume:** `gemini-neon-latest` accounted for 45% of spend ($2.69) on 4.4% of tokens (2.87M), at 17.6× the per-token cost of `claude-haiku-5.5` (which achieved 95% cache reads).
2. **Local AI is under-leveraged on turns & context:** Hybrid mode delegates *output* tokens to `coder14-ext`, while the cloud driver still pays for every turn's prompt/context and retries.
3. **Local coder failure rate (37.5%):** 21/56 spec-based calls failed—mostly Go `vet`/compile errors in `code_write_symbol` after 2 attempts on `coder14-ext` (no `coder32-ext` escalation observed in today's logs), plus 2 pre-existing compile errors in `gd_write_func`.
4. **`bash` dominates context & turns:** 653 calls (527 cloud, 566 KB output) even with `bash-output-cap.ts`.
5. **Observability gap:** `code-tools.ts` and `godot-tools.ts` don't log Ollama's `prompt_eval_count` / `eval_count`, requiring character-based estimates for local coder usage.

---

## 6. Future Improvement Ideas (Ideation Only)

1. **Tiered / Task-Aware Driver Routing (Biggest $ Impact):** Default routine loops (test runs, small edits, file inspection, CLI work) to `haiku` or local `qwen35-ext`, reserving `gemini-neon-latest` for architecture, tricky debugging, or explicit escalation.
2. **Raise `code_write_symbol` First-Pass Success Rate (62.5% → 85%+):**
   - Run `goimports` before `go vet` so `coder14-ext` doesn't fail on missing/unused imports.
   - Include sibling type/struct signatures in the local coder prompt context.
   - Verify `coder32-ext` escalation (or fail fast on type mismatches) to cut cloud retry turns.
3. **Trim `bash` Context & Turn Churn:** Filter/summarize noisy command output (`go test`, `git diff`, `ls`), batch read-only inspection commands, or route mechanical `bash` exploration loops to a local `qwen35-ext` subagent.
4. **Log Real Local-Coder Telemetry:** Record Ollama's `prompt_eval_count`, `eval_count`, model name, and pass/fail status from `code-tools.ts` / `godot-tools.ts` into a lightweight daily JSONL log or `local-usage.ts`.
5. **Pre-Flight Check Before `gd_write_func` / `code_write_symbol`:** Fail immediately with a clear hint when a file doesn't compile *before* an edit so the driver doesn't retry a blocked call.

---

## 7. Usage Report Tooling: Possible Upgrades (Deferred)

Current state: `usage-report` covers all sessions with activity, with `--since YYYY-MM-DD`, `--session <id>`, and `--csv <file>`. Energy is measured from `logs/gpu.csv` where it overlaps a session, and estimated as coder active time × 167 W otherwise (tagged `energy_source`). Deferred, not scheduled:

- **`--days N` lookback** as an alternative to `--since`.
- **CLI overrides** for `EXPORT_RATE_PER_KWH` ($0.11) and `BUSY_DRAW_W` (167 W), so rates can be changed without editing the script.
- **Measured coder tokens are already logged** (`promptTokens` / `evalTokens`, 908 records). Item 4 in section 6 is largely done for the coder. Remaining gap: non-coder local turns still lack token counts in the same form.
- **Pre-Sampler energy:** GPU power data starts 2026-12-16, so older sessions use the estimate. A longer sampler run would shrink the estimated share.
- **Estimate calibration:** compare the 167 W busy-draw estimate against measured energy on the 2 GPU-measured sessions to check the error.
- **Counterfactual scope:** the Haiku counterfactual re-prices all tokens, including cache reads, at one rate. A per-call-type breakdown would tighten it.
- **Session filter on activity, not start date:** `--since` filters on session start, so a session that starts before the cutoff but runs past it is excluded.
