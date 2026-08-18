# Using how-to-use-claude with Ollama

```bash
ollama pull mistral:7b
cat > /tmp/Modelfile.how-to-use-claude <<'MD'
FROM mistral:7b
SYSTEM """\
@/home/armcgrath/.ai/projects/how-to-use-claude/AGENTS.compact.md
"""
PARAMETER temperature 0.3
PARAMETER num_ctx 4096
MD
ollama create how-to-use-claude -f /tmp/Modelfile.how-to-use-claude
ollama run how-to-use-claude
```
