# Using cosmic-solitaire with Ollama

```bash
ollama pull mistral:7b
cat > /tmp/Modelfile.cosmic-solitaire <<'MD'
FROM mistral:7b
SYSTEM """\
@/home/armcgrath/.ai/projects/cosmic-solitaire/AGENTS.compact.md
"""
PARAMETER temperature 0.3
PARAMETER num_ctx 4096
MD
ollama create cosmic-solitaire -f /tmp/Modelfile.cosmic-solitaire
ollama run cosmic-solitaire
```
