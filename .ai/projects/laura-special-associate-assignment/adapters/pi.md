# Using laura-special-associate-assignment with pi (pi-coding-agent)

`pi` reads agent/skill files from `~/.ai/` and project context from
`<project>/.ai/`. Add an `@`-import to the project's `AGENTS.md` (or
`CLAUDE.md`) that pulls in this bundle's `AGENTS.md`.

## Per-project setup (recommended)

```bash
mkdir -p ~/projects/laura-special-associate-assignment/.ai
cat > ~/projects/laura-special-associate-assignment/.ai/AGENTS.md <<'MD'
# laura-special-associate-assignment — Per-project AI context

@/home/armcgrath/.ai/projects/laura-special-associate-assignment/AGENTS.md
MD
```

## Global setup (all sessions)

Append to `~/AGENTS.md`:

```markdown
@/home/armcgrath/.ai/projects/laura-special-associate-assignment/AGENTS.md
```
