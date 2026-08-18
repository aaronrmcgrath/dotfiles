# Using how-to-use-claude with pi (pi-coding-agent)

`pi` reads agent/skill files from `~/.ai/` and project context from
`<project>/.ai/`. Add an `@`-import to the project's `AGENTS.md` (or
`CLAUDE.md`) that pulls in this bundle's `AGENTS.md`.

## Per-project setup (recommended)

```bash
mkdir -p ~/projects/how-to-use-claude/.ai
cat > ~/projects/how-to-use-claude/.ai/AGENTS.md <<'MD'
# how-to-use-claude — Per-project AI context

@/home/armcgrath/.ai/projects/how-to-use-claude/AGENTS.md
MD
```

## Global setup (all sessions)

Append to `~/AGENTS.md`:

```markdown
@/home/armcgrath/.ai/projects/how-to-use-claude/AGENTS.md
```
