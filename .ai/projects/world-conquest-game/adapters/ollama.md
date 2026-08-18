# Using world-conquest-game with Ollama

```bash
ollama pull mistral:7b
cat > /tmp/Modelfile.world-conquest-game <<'MD'
FROM mistral:7b
SYSTEM """\
@/home/armcgrath/.ai/projects/world-conquest-game/AGENTS.compact.md
"""
PARAMETER temperature 0.3
PARAMETER num_ctx 4096
MD
ollama create world-conquest-game -f /tmp/Modelfile.world-conquest-game
ollama run world-conquest-game
```
