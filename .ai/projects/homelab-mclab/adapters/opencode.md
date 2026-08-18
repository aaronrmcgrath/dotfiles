# Using McLab with OpenCode (TUI agent)

OpenCode is referenced in the McLab memory as the chosen TUI agent for the Dell.
It accepts a system prompt or context file at startup.

## Setup

In your `~/.config/opencode/config.yaml` (or equivalent):

```yaml
system_prompt_file: /home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md
```

Or per-session, point OpenCode at the bundle:

```bash
cd ~/projects/mclab
opencode --context /home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md
```

(Exact flag name varies by OpenCode version — check `opencode --help`.)

## Why OpenCode + McLab

- **Local LLM via Ollama** = no data leaves the machine
- **TUI** = pairs well with tmux on the Dell
- **Cost** = no API spend for routine tasks
- **McLab context** = it knows your stack without you re-explaining

## Recommended model pairing (from project memory)

- **Default:** DeepSeek Chat via OpenRouter (cost-effective)
- **Complex:** Claude Sonnet (longer, harder tasks)
- **Deep agentic:** Claude Code (when you need a full agent loop)
- **Local:** Mistral:7B on iMac via Ollama (Tailscale)
