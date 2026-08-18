# Using McLab with Ollama

Two approaches: a custom **Modelfile** (recommended — persistent, repeatable) or
one-shot system prompt via `ollama run`.

## Approach 1: Modelfile (recommended)

`~/.ai/projects/homelab-mclab/ollama/Modelfile.mclab`:

```dockerfile
FROM mistral:7b

# Load McLab context as system prompt
SYSTEM """\
@/home/armcgrath/.ai/projects/homelab-mclab/AGENTS.compact.md
"""

# Tune for technical assistant use
PARAMETER temperature 0.3
PARAMETER top_p 0.9
PARAMETER num_ctx 4096
PARAMETER stop "<|im_start|>"
PARAMETER stop "<|im_end|>"
```

Build and run:

```bash
# Pull the base model first
ollama pull mistral:7b

# Create the custom model
cd ~/.ai/projects/homelab-mclab/ollama
ollama create mclab -f Modelfile.mclab

# Chat
ollama run mclab "what's the current state of the iMac reimage?"
```

## Approach 2: One-shot system prompt (no Modelfile)

For a quick interactive session, read the compact context into a heredoc:

```bash
ollama run mistral:7b "$(cat ~/.ai/projects/homelab-mclab/AGENTS.compact.md)

---

Question: what's next for the homelab?"
```

Note: this works but is awkward for back-and-forth.

## Approach 3: Open WebUI integration (post-Phase 8)

Once Open WebUI is running on the iMac, the McLab context can be loaded
per-conversation via the UI's "System Prompt" field. The compact file fits
neatly into most local model context windows.

## Model size guidance

| Model | Context budget | Use case |
|---|---|---|
| `phi3:mini` (3.8B) | 4K | Light Q&A, very fast, less accurate |
| `llama3.2:3b` | 8K | Decent all-rounder |
| `qwen2.5:3b` | 32K | Long context, surprising quality |
| `mistral:7b` | 8–32K | Best quality at 7B — recommended default |
| `qwen2.5:7b` | 32K | Strong on code, long context |

`AGENTS.compact.md` is ~900 tokens → fits in any of these.
`AGENTS.md` is ~3K tokens → needs `qwen2.5:3b+` or `mistral:7b`.

## Gotcha: Ollama on Dell

The Dell has only Intel UHD 620 — CPU-only inference. Stick to ≤3B parameter
models on Dell. For 7B+, use Ollama on the iMac over Tailscale.
