# Using world-conquest-game with pi (pi-coding-agent)

`pi` reads agent/skill files from `~/.ai/` and project context from
`<project>/.ai/`. Add an `@`-import to the project's `AGENTS.md` (or
`CLAUDE.md`) that pulls in this bundle's `AGENTS.md`.

## Per-project setup (recommended)

```bash
mkdir -p ~/projects/world-conquest-game/.ai
cat > ~/projects/world-conquest-game/.ai/AGENTS.md <<'MD'
# world-conquest-game — Per-project AI context

@/home/armcgrath/.ai/projects/world-conquest-game/AGENTS.md
MD
```

## Global setup (all sessions)

Append to `~/AGENTS.md`:

```markdown
@/home/armcgrath/.ai/projects/world-conquest-game/AGENTS.md
```
