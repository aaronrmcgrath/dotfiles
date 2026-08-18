# Using McLab with Any Other AI Tool

`AGENTS.md` and `AGENTS.compact.md` are plain markdown. Any tool that
accepts a system prompt, context file, or pre-prompt can use them.

## Quick patterns

### 1. Paste into a chat's "Custom Instructions" field
Open ChatGPT / Claude.ai / Gemini / etc. settings, paste the contents of
`AGENTS.compact.md` into "Custom Instructions" or "System Prompt."

### 2. CLI tools that take a `--system-prompt-file` flag
```bash
llm --system-prompt-file ~/.ai/projects/homelab-mclab/AGENTS.compact.md "next homelab step?"
aichat --system-prompt-file ~/.ai/projects/homelab-mclab/AGENTS.compact.md
```

### 3. curl-based APIs
```bash
curl https://api.openai.com/v1/chat/completions \
  -H "Authorization: Bearer $OPENAI_API_KEY" \
  -d @- <<EOF
{
  "model": "gpt-4o",
  "messages": [
    {"role": "system", "content": "$(cat ~/.ai/projects/homelab-mclab/AGENTS.compact.md)"},
    {"role": "user", "content": "what's the current state of phase 0?"}
  ]
}
EOF
```

### 4. Local file injection (most CLI agents)
Most modern CLI agents (aider, cody-cli, etc.) accept a context file.
Point them at `AGENTS.md` or `AGENTS.compact.md` as appropriate.

## When to use which file

- **`AGENTS.md`** (~3K tokens) — when context window ≥ 4K and you want
  the full task list + all device details
- **`AGENTS.compact.md`** (~900 tokens) — when context window is tight
  (small local models, mobile, etc.) or for routine Q&A

## Updating the bundle

The source of truth for the project is the McLab v8 plan
(`context/homelab-plan-v8.md`). When the plan changes:

1. Update `homelab-plan-v8.md`
2. Update `homelab-plan-changelog.md` with a new version section
3. Update the relevant sections in `AGENTS.md`
4. If compact facts change, update `AGENTS.compact.md`
5. Update `data/tasks.json` to mark items done/added
6. Update `data/devices.json` if hardware/roles shift
