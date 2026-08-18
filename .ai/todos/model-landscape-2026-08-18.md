---
title: Model Landscape — August 2026
created: 2026-08-18
updated: 2026-08-18
confidence: medium-high (knowledge cutoff Jan 2026; pricing approximate)
sources:
  - Claude conv 143: "OpenRouter API gateway overview and safety"
  - Claude conv 138: "Running open harness and pydantic on iMac with OpenRouter"
  - sitepoint.com: "MiniMax 2.5 vs Llama 3.1 vs DeepSeek — local coding model benchmark 2026"
  - pi config: ~/.pi/agent/settings.json (defaultModel: minimax/minimax-m3)
  - pi config: ~/.pi/agent/models.json (Ollama local models)
---

# Model Landscape — August 2026

> ⚠️ **DISCLAIMER — read first**
>
> This is **research, not tested.** Recommendations are based on
> documentation and prior conversation data, not hands-on benchmarking by
> the user. Validate on your own tasks before committing.
>
> **Re-visit this doc regularly** — the landscape moves fast:
> - **Pricing:** re-check every 1-3 months
> - **Model availability:** monthly (new models drop often)
> - **This doc:** refresh quarterly
>
> Add your test results to `## Test log` at the bottom as you go.

Optimized for: **token/cost efficiency, price, speed, safety, accuracy**.

> ⚠️ **Caveats:** Pricing changes weekly. Re-check providers before committing.
> "Best open" doesn't mean best period — frontier closed models (Claude Opus,
> GPT-5, Gemini 2.5 Pro, **MiniMax-M3**) still beat every other open model on
> hard reasoning. This doc is for **cost-conscious** model selection across
> hosted and local.

## Your setup (relevant context)

- **Harness:** pi (pi-coding-agent), default provider OpenRouter
- **Default model:** `minimax/minimax-m3` (frontier closed-ish, MiniMax M3)
- **OpenRouter key:** not yet configured (only anthropic auth present)
- **Ollama local models** already configured in pi:
  - `qwen2.5-coder:1.5b-fast` (ctx 2k, max 1k) — autocomplete only
  - `qwen2.5-coder:1.5b` (ctx 32k, max 2k)
  - `qwen2.5-coder:7b` (ctx 32k, max 2k) — best local ceiling
  - `llama3.2:3b` (ctx 8k, max 2k)
- **Budget:** $15-20/month (per Claude conv 138)
- **Hardware:** Dell (i5-8250U, 8GB, no GPU) is the dev machine; iMac (Mid-2011) is the future server
- **OpenRouter fee:** 5.5% on credit purchases only; per-token pricing is pass-through

---

## Top 5 — General Models (any use case)

| # | Model | Provider | Best via | Approx $/Mtok (in/out) | Notes |
|---|---|---|---|---|---|
| 1 | **MiniMax-M3** | MiniMax (closed) | OpenRouter, MiniMax API | varies — check OpenRouter | Your current default. Frontier. |
| 2 | **Claude Sonnet 4.6** | Anthropic | OpenRouter, Anthropic API | $3 / $15 | Strong all-rounder, fast |
| 3 | **DeepSeek V3.2** | DeepSeek (open) | OpenRouter, DeepSeek API | $0.25 / $0.38 | Best $/perf. 80% default. |
| 4 | **Qwen 2.5 72B Instruct** | Alibaba (open) | OpenRouter, Together | $0.40 / $0.40 | 128k ctx, strong reasoning |
| 5 | **Llama 3.3 70B** | Meta (open) | Groq (free!), OpenRouter | $0.59 / $0.79 | Fast on Groq free tier |
| HM | **DeepSeek-R1** | DeepSeek (open) | OpenRouter, DeepSeek API | $0.55 / $2.19 | Best open *reasoning* — shows chain-of-thought. Honorable mention at #5. |

**Default routing for general work:**
- **Cheap everything:** DeepSeek V3.2 (use for 80% of work)
- **Quality-critical:** MiniMax-M3 or Claude Sonnet 4.6
- **Hard reasoning:** DeepSeek-R1 (cheaper than M3 for this)
- **Free fallback:** Groq with Llama 3.3 70B (for casual queries)

---

## Categories — by use case

For each category: **Best** / **Middle** / **Cheapest**, with separate
**Hosted (OpenRouter)** and **Local (Ollama)** columns where local makes sense.

### 1. Low-lift everyday / compute tasks
*Examples: summarize email, format list, unit conversion, "what's 15% of $200"*

| Tier | Hosted (OpenRouter) | Local (Ollama) |
|---|---|---|
| **Best** | Claude Sonnet 4.6 (if quality matters) | `qwen2.5-coder:7b` |
| **Middle** | DeepSeek V3.2 | `qwen2.5-coder:1.5b` |
| **Cheapest** | Gemini Flash Lite (~$0.25/$1.50) | `llama3.2:3b` |

**Recommendation:** Local is fine for these. `qwen2.5-coder:1.5b` handles
formatting/summarization faster than any API call. For trivial Q&A, Gemini
Flash Lite free tier is the cheapest hosted option.

---

### 2. Research / explore / critical thinking
*Examples: "state of X", compare papers, find flaws in arguments, multi-doc synthesis*

| Tier | Hosted (OpenRouter) | Local (Ollama) |
|---|---|---|
| **Best** | **DeepSeek-R1** (reasoning) or **MiniMax-M3** | (none — too big to run well) |
| **Middle** | Qwen 2.5 72B (128k ctx) | — |
| **Cheapest** | DeepSeek V3.2 | `llama3.2:3b` for trivial research |

**Recommendation:** **DeepSeek-R1** is the sweet spot — cheap, exposes its
chain-of-thought, strong on critical thinking. Use **MiniMax-M3** when you
need the frontier quality. Long-context synthesis (full papers) → Qwen 72B's
128k window.

---

### 3. Code work / programming / reviewing
*Examples: write a function, review a PR, debug, refactor, multi-file context*

| Tier | Hosted (OpenRouter) | Local (Ollama) |
|---|---|---|
| **Best** | **MiniMax-M3** or **Claude Sonnet 4.6** | (none — 7B is too small for serious work) |
| **Middle** | DeepSeek V3.2 (very strong on code) | `qwen2.5-coder:7b` (decent for review) |
| **Cheapest** | Qwen 2.5-Coder 7B / DeepSeek-Coder-V2 Lite | `qwen2.5-coder:1.5b` (autocomplete only) |

**Recommendation:** **Claude Sonnet 4.6** for serious code work — best
balance of quality/cost. **DeepSeek V3.2** as the cost-efficient default
for most code tasks. **MiniMax-M3** when you need the absolute frontier
quality (complex multi-file refactor). Local `qwen2.5-coder:7b` is useful
for quick reviews or working offline.

---

### 4. Security review
*Examples: audit code for vulns, explain CVE, review auth, threat modeling*

| Tier | Hosted (OpenRouter) | Local (Ollama) |
|---|---|---|
| **Best** | **MiniMax-M3** or **Claude Opus 4.6** | (not recommended) |
| **Middle** | **DeepSeek-R1** (reasoning) or **Claude Sonnet 4.6** | — |
| **Cheapest** | Qwen 2.5-Coder 7B (triage only) | — |

**⚠️ Real talk:** For high-stakes security review, **closed frontier models
still win.** MiniMax-M3, Claude Opus 4.6, GPT-5, Gemini 2.5 Pro are
meaningfully more accurate at finding subtle vulns and not hallucinating
false positives. Open models are useful for **triage and first-pass review**;
never rely on them as the only reviewer for production code.

**Recommendation:**
- Triage with **Qwen 2.5-Coder 7B** (cheap, fast) or **DeepSeek-R1**
- Final pass on **MiniMax-M3 or Claude Sonnet/Opus** for anything flagged
  or anything sensitive

---

### 5. Planning
*Examples: project breakdown, "what first", step design, decision analysis*

| Tier | Hosted (OpenRouter) | Local (Ollama) |
|---|---|---|
| **Best** | **DeepSeek-R1** or **MiniMax-M3** | — |
| **Middle** | Qwen 2.5 72B (long context) | — |
| **Cheapest** | Llama 3.3 70B (via Groq free tier) | `qwen2.5-coder:7b` (basic) |

**Recommendation:** **DeepSeek-R1** for tight multi-step plans. **MiniMax-M3**
when context awareness matters. **Free Groq tier with Llama 3.3 70B** for
casual planning that doesn't need frontier quality.

---

## Multimodal (vision + audio)

Not covered in the categories above. Quick reference if you need it.

**Vision (image input):**
- **Best:** MiniMax-M3, Claude Sonnet 4.6, GPT-4o, Gemini 2.5 Pro
- **Cheapest:** Qwen2-VL-7B (local via Ollama, free), Llama 3.2 Vision 11B
- **Open source specialist:** Qwen2-VL (best open vision model)

**Audio (input + output):**
- **Best:** Gemini 2.5 Pro (native audio), GPT-4o realtime API
- **Cheapest:** Whisper (transcription only, local via Ollama)
- **Open source:** Whisper large-v3 for STT, Bark/Piper for TTS

**Recommendation:** for image-based homelab work (screenshots, error
photos, receipts), **Gemini 2.5 Pro** via OpenRouter is the cheapest
strong option. For local-only, **Qwen2-VL-7B** via Ollama works on the
Dell (slowly).

---

## Cost planning — your $15-20/month budget

| Workload | Model | Est. monthly cost |
|---|---|---|
| Daily coding (50 sessions, ~100k tokens each) | DeepSeek V3.2 | ~$2-3 |
| Weekly complex task (1-2 sessions) | MiniMax-M3 | ~$3-5 |
| Security reviews (1-2/month) | MiniMax-M3 or Opus | ~$1-2 |
| Research/planning (mixed) | DeepSeek-R1 | ~$1-2 |
| Free-tier exploration | Gemini Flash Lite, Groq free, Llama 3.3 free | $0 |
| **OpenRouter fee (5.5% on credit purchase)** | — | +$0.50-1 |

**Likely realistic monthly: $8-12**, well under budget. Reserve the
frontier models for the 20% of tasks that need them.

---

## Safety notes

- **Refusal behavior:** Claude and MiniMax are most carefully trained. Qwen
  2.5 and Llama 3.3 have reasonable safety training. DeepSeek and Mistral
  are more permissive. Phi-4 is light.
- **Hallucination:** DeepSeek-R1 hallucinates less than non-reasoning
  models because it "thinks out loud" — you can catch errors in the chain.
  Qwen 2.5 72B and Claude Sonnet 4.6 are also strong here.
- **Prompt injection / jailbreaks:** All open models are meaningfully more
  vulnerable than closed frontier models. Don't put them in front of
  untrusted user input without a wrapper.

## Re-check cadence

- **Pricing:** re-check every 1-3 months
- **Model availability:** monthly (new open models drop often)
- **This doc:** refresh quarterly

## OpenRouter gotchas (from your conv 143)

- Free tier: 50 req/day, 20 req/min (no credits); 1000 req/day with $10+
  credits
- 5.5% fee on credit purchases, not on per-token
- "Zero Completion Insurance" — failed requests don't charge
- Disable provider-side data retention at the account level if privacy
  matters
- Family use: one account, multiple API keys, spending caps per key

---

## Test log

> **Add your actual test results here as you try these models.** Format:
> `YYYY-MM-DD | model | task | result | notes`

*(no tests yet — this section is for the user to fill in)*
