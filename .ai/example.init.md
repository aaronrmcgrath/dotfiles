---
name: ai-config
version: "2.0"
description: Vendor-neutral AI assistant configuration base layer
author: Example User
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

## Active Projects

Project bundles live in `projects/<name>/`. Each is a self-contained, portable
context bundle any AI harness can load.

| Project | Bundle | Purpose |
|---|---|---|
| Example Project | `projects/example-bundle/` | Demonstrates the portable bundle pattern |

### Loading a project

The harness that supports `@`-imports will resolve the reference on read.

@/home/username/.ai/projects/example-bundle/AGENTS.md
