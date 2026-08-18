# Using cosmic-solitaire with pi (pi-coding-agent)

`pi` reads agent/skill files from `~/.ai/` and project context from
`<project>/.ai/`. Add an `@`-import to the project's `AGENTS.md` (or
`CLAUDE.md`) that pulls in this bundle's `AGENTS.md`.

## Per-project setup (recommended)

```bash
mkdir -p ~/projects/cosmic-solitaire/.ai
cat > ~/projects/cosmic-solitaire/.ai/AGENTS.md <<'MD'
# cosmic-solitaire — Per-project AI context

@/home/armcgrath/.ai/projects/cosmic-solitaire/AGENTS.md
MD
```

## Global setup (all sessions)

Append to `~/AGENTS.md`:

```markdown
@/home/armcgrath/.ai/projects/cosmic-solitaire/AGENTS.md
```
