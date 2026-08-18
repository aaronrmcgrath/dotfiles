# Using homestead-land-management with pi (pi-coding-agent)

`pi` reads agent/skill files from `~/.ai/` and project context from
`<project>/.ai/`. Add an `@`-import to the project's `AGENTS.md` (or
`CLAUDE.md`) that pulls in this bundle's `AGENTS.md`.

## Per-project setup (recommended)

```bash
mkdir -p ~/projects/homestead-land-management/.ai
cat > ~/projects/homestead-land-management/.ai/AGENTS.md <<'MD'
# homestead-land-management — Per-project AI context

@/home/armcgrath/.ai/projects/homestead-land-management/AGENTS.md
MD
```

## Global setup (all sessions)

Append to `~/AGENTS.md`:

```markdown
@/home/armcgrath/.ai/projects/homestead-land-management/AGENTS.md
```
