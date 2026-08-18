# Using homestead-land-management with Ollama

```bash
ollama pull mistral:7b
cat > /tmp/Modelfile.homestead-land-management <<'MD'
FROM mistral:7b
SYSTEM """\
@/home/armcgrath/.ai/projects/homestead-land-management/AGENTS.compact.md
"""
PARAMETER temperature 0.3
PARAMETER num_ctx 4096
MD
ollama create homestead-land-management -f /tmp/Modelfile.homestead-land-management
ollama run homestead-land-management
```
