# Using laura-special-associate-assignment with Ollama

```bash
ollama pull mistral:7b
cat > /tmp/Modelfile.laura-special-associate-assignment <<'MD'
FROM mistral:7b
SYSTEM """\
@/home/armcgrath/.ai/projects/laura-special-associate-assignment/AGENTS.compact.md
"""
PARAMETER temperature 0.3
PARAMETER num_ctx 4096
MD
ollama create laura-special-associate-assignment -f /tmp/Modelfile.laura-special-associate-assignment
ollama run laura-special-associate-assignment
```
