# Using noah-s-roblox-game with pi (pi-coding-agent)

`pi` reads agent/skill files from `~/.ai/` and project context from
`<project>/.ai/`. Add an `@`-import to the project's `AGENTS.md` (or
`CLAUDE.md`) that pulls in this bundle's `AGENTS.md`.

## Per-project setup (recommended)

```bash
mkdir -p ~/projects/noah-s-roblox-game/.ai
cat > ~/projects/noah-s-roblox-game/.ai/AGENTS.md <<'MD'
# noah-s-roblox-game — Per-project AI context

@/home/armcgrath/.ai/projects/noah-s-roblox-game/AGENTS.md
MD
```

## Global setup (all sessions)

Append to `~/AGENTS.md`:

```markdown
@/home/armcgrath/.ai/projects/noah-s-roblox-game/AGENTS.md
```
