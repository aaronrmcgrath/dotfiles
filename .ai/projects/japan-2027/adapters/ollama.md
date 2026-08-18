# Using japan-2027 with Ollama

```bash
ollama pull mistral:7b
cat > /tmp/Modelfile.japan-2027 <<'MD'
FROM mistral:7b
SYSTEM """\
@/home/armcgrath/.ai/projects/japan-2027/AGENTS.compact.md
"""
PARAMETER temperature 0.3
PARAMETER num_ctx 4096
MD
ollama create japan-2027 -f /tmp/Modelfile.japan-2027
ollama run japan-2027
```
