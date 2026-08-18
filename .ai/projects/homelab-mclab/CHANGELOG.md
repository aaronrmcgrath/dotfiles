# Changelog

All notable changes to this bundle.

## 1.0 — 2026-05-01

Initial extraction from Claude data export.

- Extracted McLab project (`019d4b5d-472e-74d9-b945-09d993a80db7`) from
  `claude_data/.../projects/` and `memories.json`.
- Captured 9 project documents (v1 → v8) + 1 diagnostic note
  (iMac shutdown hang) + Claude project memory.
- Built `AGENTS.md` (~3K tokens) as the canonical full-context file.
- Built `AGENTS.compact.md` (~900 tokens) for small local models.
- Built machine-readable `data/devices.json`, `data/tasks.json`,
  `data/network.json`.
- Wrote tool adapters: pi, ollama, opencode, claude-code, generic.
- Synthesized project memory into `context/memory.md` for reference.

## Source fidelity

- The plan versions in `context/homelab-plan-v8.md` and the device map
  in `AGENTS.md` reflect **v8.0 as of 2026-04-21** — the latest in the
  export.
- `context/memory.md` is a verbatim copy of the Claude project's memory
  block from `memories.json` (no rewriting).
- The `homelab-plan-changelog.md` is a synthesized summary of v1 → v8
  diffs (originally scattered across each version's `## Changelog` section).
