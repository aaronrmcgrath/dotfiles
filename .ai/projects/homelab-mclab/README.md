# McLab Homelab — Portable AI Context Bundle

**Source:** Claude data export (project `019d4b5d-...`).
**Generated:** 2026-05-01.
**Last updated:** 2026-08-18 (Dell hardware + network refresh; no task status changes).
**Operator:** Aaron.

A vendor-neutral, tool-agnostic bundle of the McGrath home lab project context.
Drop the right file into any AI tool that accepts markdown context, and it
immediately knows your devices, services, current state, and the way you
like to work.

## What's in here

```
homelab-mclab/
├── AGENTS.md                   # Full canonical context (~3K tokens)
├── AGENTS.compact.md           # Compact for small local models (~900 tokens)
├── README.md                   # This file
├── CHANGELOG.md
├── context/
│   ├── homelab-plan-v8.md      # Latest plan (v8.0, 2026-04-21)
│   ├── homelab-plan-changelog.md  # v1 → v8 changelog summary
│   ├── imac-hdd-notes.md       # iMac shutdown hang diagnosis
│   └── memory.md               # Full Claude project memory dump
├── adapters/
│   ├── pi.md                   # pi-coding-agent usage
│   ├── ollama.md               # Ollama Modelfile + system prompt usage
│   ├── opencode.md             # OpenCode TUI usage
│   ├── claude-code.md          # Claude Code usage
│   └── generic.md              # Any other tool (curl, llm, aichat, etc.)
└── data/
    ├── devices.json            # Machine-readable device inventory
    ├── tasks.json              # Machine-readable task list (50 tasks, 8 phases)
    └── network.json            # Machine-readable network topology
```

## Quick start

| If you use… | Read… |
|---|---|
| pi (this tool) | `adapters/pi.md` |
| Ollama (local) | `adapters/ollama.md` |
| OpenCode TUI | `adapters/opencode.md` |
| Claude Code | `adapters/claude-code.md` |
| Anything else | `adapters/generic.md` |

For all of them, the actual context to load is `AGENTS.md` (full) or
`AGENTS.compact.md` (small models).

## Design principles

1. **Markdown-first.** Every AI tool reads markdown. No proprietary formats.
2. **Two sizes.** Full for large context windows, compact for ≤7B local models.
3. **YAML frontmatter.** Tools that want metadata can parse it; tools that don't
   can ignore it — markdown still renders fine.
4. **JSON sidecars.** For tools that prefer structured data over prose.
5. **Vendor-neutral.** No Claude/OpenAI/Ollama-specific assumptions in the
   context itself. Tool-specific quirks live in `adapters/`.
6. **One canonical source.** `context/homelab-plan-v8.md` is the ground truth.
   `AGENTS.md` summarizes it; `data/*.json` structures it.

## Origin

The original McLab context lived as a Claude.ai **project** (UUID
`019d4b5d-472e-74d9-b945-09d993a80db7`) with 9 versioned documents (v1 → v8)
and a project-specific memory in `memories.json`. Claude.ai projects don't
export as portable context — they're tied to that one vendor.

This bundle is the portable equivalent. Generated from the export, structured
to work anywhere.

## Maintenance

When the homelab plan changes:

1. Edit `context/homelab-plan-v8.md` (or increment to v9)
2. Update `CHANGELOG.md`
3. Sync `AGENTS.md` and `AGENTS.compact.md`
4. Update `data/tasks.json` and `data/devices.json`

See `adapters/generic.md` for the full update checklist.

## Recent updates

- **2026-08-18** — Homelab cleanup. Dell section refreshed
  (Hyprland 0.56.2, kernel 7.1.8, RAM verified, Tailscale active,
  local Ollama models updated with strikethrough history). Network
  diagram + `data/devices.json` synced. No task status changes;
  iMac storage decision unchanged.
