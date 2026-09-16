# Local Models with pi — 2026-09-16

## Context
First session running pi against local Ollama models (qwen2.5-coder:14b, llama3.1:8b) on RX 9060 XT (16 GB VRAM) via ROCm. Goal: use local models for privacy, testing, and experimentation — **not** as a permanent default. openrouter/minimax-m3 stays the default.

## What worked
- Ollama + ollama-rocm on RX 9060 XT — qwen2.5-coder:14b at 100% GPU, ~9.5 GB VRAM, ~7.3s for a fib-with-explanation response (vs ~60s on CPU). Roughly 8x faster.
- pi's `~/.pi/agent/models.json` correctly registers both `llama3.1:8b` and `qwen2.5-coder:14b` under provider `ollama` (baseUrl `http://localhost:11434/v1`, `api: openai-completions`, dummy apiKey `ollama`, `compat.supportsDeveloperRole: false`, `compat.supportsReasoningEffort: false`).
- Launch with `/model` or CLI flags `--provider ollama --model qwen2.5-coder:14b --api-key ollama`.

## What broke / gotchas

### 1. Context bleed
When switching from a cloud model to local mid-session, the previous model's last output stays in conversation history. qwen2.5-coder kept completing the pattern of the previous cloud assistant's tail ("Want me to do any of those? Optional next moves...") and regurgitated it as its own response.

**Mitigation:** Start fresh sessions (`/clear` or new session) when switching providers. Don't switch mid-conversation if you can avoid it.

### 2. Wrong tool-call format
Local model tried to call the `bash` tool but emitted raw JSON (`{"name":"bash","arguments":{...}}`) as text. pi's tool format is XML-style with specific `<function_calls>` / `<invoke>` blocks. qwen2.5-coder wasn't trained on pi's schema and just emits whatever schema it knows.

**Mitigation options (for later sessions):**
- Prime the model in the first user turn: "Use pi's tool format: `<function_calls><invoke name=\"bash\"><parameter name=\"command\">...</command></invoke></function_calls>`"
- Use `--system-prompt` to inject a one-liner with the format
- Write a small `~/.pi/agent/settings.json` snippet or extension that prepends format guidance
- Bigger/well-formatted models handle this better; qwen2.5-coder:14b gets confused by long system prompts with structured tool definitions

### 3. AGENTS.md / skill instructions read as immediate tasks
The local model treated skill descriptions in `AGENTS.md` (e.g., "QA Tester will run tests, lint, security reviews") as a task to execute *right now*, even when the user's prompt was "test". It then narrated what it would do without actually doing it.

**Mitigation:** Add a hint to `AGENTS.md` preamble like "Skills are reference material. Invoke only when the user explicitly asks or the situation matches." — or wait until larger local models are tested.

### 4. Hallucinated "no" / overreach
Model responded "No" to a question that wasn't addressed to it (it was the user quoting a previous cloud output back). It assumed decision authority it didn't have.

**Mitigation:** Same as #3 — explicit role framing in system prompt. Bigger models get this right more often.

## Config facts to remember

- **Default stays openrouter/minimax-m3.** Don't touch `~/.pi/agent/settings.json` `defaultProvider`/`defaultModel` keys. They are camelCase, not snake_case (a previous attempt wrote `default_model` which pi ignored).
- **Local models are switch-on-demand only.** Use `/model` or CLI flags. No auto-routing.
- **VRAM budget on 16 GB:**
  - qwen2.5-coder:14b → ~9.5 GB
  - llama3.1:8b → ~5 GB
  - qwen2.5:14b (general) → ~10 GB (fits alongside coder, not alongside both)
  - qwen2.5-coder:32b-q4 → ~20 GB — **will not fit**, skip
- **Compat flags needed for Ollama:** `supportsDeveloperRole: false`, `supportsReasoningEffort: false`. Already set in models.json — don't lose them.

## When coming back to this

1. Pull `qwen2.5:14b` (general) only when ready — ~10 GB.
2. Test tool-format with `--system-prompt` injection before adding it permanently.
3. Consider a small extension that prepends a tool-format primer for any model under ~30B params.
4. If a model gets stuck in context-bleed loops, `/clear` and restart.

## References
- pi docs: `~/.npm-global/lib/node_modules/@earendil-works/pi-coding-agent/docs/models.md`
- pi docs: `~/.npm-global/lib/node_modules/@earendil-works/pi-coding-agent/docs/custom-provider.md`
- Config: `~/.pi/agent/settings.json`, `~/.pi/agent/models.json`, `~/.pi/agent/auth.json`
- Ollama models dir: `~/.local/share/ollama/` (or check `ollama list`)