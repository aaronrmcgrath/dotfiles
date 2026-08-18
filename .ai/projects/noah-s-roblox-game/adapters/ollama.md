# Using noah-s-roblox-game with Ollama

```bash
ollama pull mistral:7b
cat > /tmp/Modelfile.noah-s-roblox-game <<'MD'
FROM mistral:7b
SYSTEM """\
@/home/armcgrath/.ai/projects/noah-s-roblox-game/AGENTS.compact.md
"""
PARAMETER temperature 0.3
PARAMETER num_ctx 4096
MD
ollama create noah-s-roblox-game -f /tmp/Modelfile.noah-s-roblox-game
ollama run noah-s-roblox-game
```
