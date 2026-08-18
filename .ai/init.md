---
name: ai-config
version: "2.0"
description: Vendor-neutral AI assistant configuration base layer
author: Aaron McGrath
tracked: dotfiles bare repo
sources:
  - user.md
  - machine.md
  - skills/domains/
  - agents/
  - commands/
generated:
  - ~/AGENTS.md
  - ~/.claude/skills/*/SKILL.md
---

# AI Config — Global Base Layer

This directory (`~/.ai/`) is the single source of truth for AI assistant configuration across all vendors and tools. It is tracked in the dotfiles bare repo alongside `.config/nvim/` and other portable configs.

## Design Principles

1. **Vendor-neutral source** — all content here is plain markdown organized by purpose, not by vendor.
2. **Minimal compile surface** — Claude consumes via native `@`-imports and symlinks; other vendors get a concatenated `~/AGENTS.md`. We don't pre-pay for formats that don't exist yet.
3. **Layered** — system (`machine.md`) + user (`user.md`) form the base. Projects add on top via `<project>/.ai/`.
4. **Idempotent** — `init-machine` and `compile-ai-config` are safe to re-run at any time.

## Layer Map

| File | Tracked | Mechanism | Consumer |
|---|---|---|---|
| `user.md` | **gitignored** | `@`-import in CLAUDE.md | Claude Code |
| `machine.md` | **gitignored** | `@`-import in CLAUDE.md | Claude Code |
| `init.md` | yes | `@`-import in CLAUDE.md | Claude Code |
| `example.user.md` | yes | copy → `user.md` on new install | humans |
| `example.machine.md` | yes | reference for `init-machine` output | humans |
| `skills/domains/*.md` | yes | compiled → `SKILL.md` | Claude Code (progressive) |
| `agents/*.md` | yes | symlinked → `~/.claude/agents/` | Claude Code |
| `commands/*.md` | yes | symlinked → `~/.claude/commands/` | Claude Code |
| `user.md` + `machine.md` + others | — | concatenated → `~/AGENTS.md` | All other vendors |
| `projects/<name>/` | varies | `@`-import in `init.md` (preserved in `~/AGENTS.md`) | pi + any `@`-import-aware harness |

## New Machine Setup

```bash
cp ~/.ai/example.user.md ~/.ai/user.md   # then edit with your details
bin/init-machine                          # generates machine.md from system info
```

`user.md` and `machine.md` are gitignored — they contain personal/machine-specific data
and must never be committed to a public repo.

## Extending

- Add a domain skill: drop a `.md` in `skills/domains/`, recompile.
- Add an agent: write `agents/<name>.md`, re-run symlink step.
- Add a vendor target: add a compile case in `bin/compile-ai-config`.
- Per-project overrides: `<project>/.ai/` + `<project>/.claude/CLAUDE.md`.


---


---


---


---


---


---


---


---


---


---


---


---


---


---


---


---

## Active Projects

Project bundles live in `projects/<name>/`. Each is a self-contained, portable
context bundle any AI harness can load (pi resolves `@`-imports at runtime;
Ollama/Open WebUI/claude-code load the same file directly — see each bundle's
`adapters/` dir).

| Project | Bundle | Purpose |
|---|---|---|
| cosmic-solitaire | `projects/cosmic-solitaire/` |  |
| McLab Homelab | `projects/homelab-mclab/` | McGrath home lab — devices, services, current state, decision log |
| homestead-land-management | `projects/homestead-land-management/` |  |
| how-to-use-claude | `projects/how-to-use-claude/` |  |
| japan-2027 | `projects/japan-2027/` |  |
| laura-special-associate-assignment | `projects/laura-special-associate-assignment/` |  |
| noah-s-roblox-game | `projects/noah-s-roblox-game/` |  |
| world-conquest-game | `projects/world-conquest-game/` |  |

### Loading a project

The harness that supports `@`-imports will resolve the reference on read.
`compile-ai-config` does not auto-walk `projects/` — the references below are
preserved verbatim into `~/AGENTS.md`.

@/home/armcgrath/.ai/projects/cosmic-solitaire/AGENTS.md
@/home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md
@/home/armcgrath/.ai/projects/homestead-land-management/AGENTS.md
@/home/armcgrath/.ai/projects/how-to-use-claude/AGENTS.md
@/home/armcgrath/.ai/projects/japan-2027/AGENTS.md
@/home/armcgrath/.ai/projects/laura-special-associate-assignment/AGENTS.md
@/home/armcgrath/.ai/projects/noah-s-roblox-game/AGENTS.md
@/home/armcgrath/.ai/projects/world-conquest-game/AGENTS.md
