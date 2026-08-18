# Using japan-2027 with pi (pi-coding-agent)

`pi` reads agent/skill files from `~/.ai/` and project context from
`<project>/.ai/`. Add an `@`-import to the project's `AGENTS.md` (or
`CLAUDE.md`) that pulls in this bundle's `AGENTS.md`.

## Per-project setup (recommended)

```bash
mkdir -p ~/projects/japan-2027/.ai
cat > ~/projects/japan-2027/.ai/AGENTS.md <<'MD'
# japan-2027 — Per-project AI context

@/home/armcgrath/.ai/projects/japan-2027/AGENTS.md
MD
```

## Global setup (all sessions)

Append to `~/AGENTS.md`:

```markdown
@/home/armcgrath/.ai/projects/japan-2027/AGENTS.md
```
