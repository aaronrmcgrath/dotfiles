---
name: memory
description: Project memory tracker. Records key decisions, context, and things the AI team should remember. Uses mempalace convention for long-term storage.
---

# Project Memory

> Lightweight project memory for this session/context.
> When something should be stored in your long-term AI memory, tag it:
> `[[mempalace:wing/room/topic]]`

## Key Decisions

- [{{date}}] {{decision made}} — {{rationale}}

## Context & State

- Current feature/branch: {{name}}
- Last PRD processed: {{name}}
- Open issues: {{list or "none"}}

## Patterns Learned

- {{project-specific pattern or convention discovered}}

## MemPalace Entries (tagged)

> When adding to long-term memory, use this format:
> ```
> [[mempalace:wing/room/topic]] Summary of what to remember
> ```
> The MCP server will write this to the memory DB on session end.
