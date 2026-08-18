# Using McLab with pi (pi-coding-agent)

`pi` reads agent/skill files from `~/.ai/` and project context from `<project>/.ai/`.
The simplest path: add an `@`-import line to the project's `AGENTS.md` (or `CLAUDE.md`)
that pulls in this bundle's `AGENTS.md`.

## Option 1 — Global `~/.ai/AGENTS.md` import (project-agnostic)

Append to `~/AGENTS.md`:

```markdown
# McLab Homelab (always-on context)

@/home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md
```

Pros: every session sees the homelab context. Cons: it's there even when irrelevant.

## Option 2 — Per-project (recommended for homelab work)

Create `~/projects/mclab/.ai/AGENTS.md` (or wherever you keep the project):

```markdown
# McLab — Per-project AI context

@/home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md
```

Then `cd` into that project before running `pi`.

## Option 3 — Symlink for fast access

```bash
ln -s /home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md \
      ~/projects/mclab/.ai/AGENTS.md
```

## Reading machine-readable data

If pi needs the structured task list:

```bash
cat /home/armcgrath/.ai/projects/homelab-mclab/data/tasks.json
```

For the device inventory:

```bash
cat /home/armcgrath/.ai/projects/homelab-mclab/data/devices.json
```

## Skill/agent reuse

This bundle does NOT redefine skills/agents. Use the existing
`~/.ai/agents/dev.md`, `~/.ai/agents/qa-tester.md`, `~/.ai/agents/orchestrator.md`
etc. as-is. The McLab `AGENTS.md` only adds project context.
