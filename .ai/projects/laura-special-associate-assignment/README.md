# Laura - Special Associate Assignment — Portable AI Context Bundle

**Source:** Claude data export, project `019dabdd-fe75-7467-8f50-8f3c5fc241cd`.
**Extracted:** 2026-08-18.
**Operator:** Aaron.

A vendor-neutral, tool-agnostic bundle of the **Laura - Special Associate Assignment** project context.
Drop the right file into any AI tool that accepts markdown context, and it
immediately knows your project's state, decisions, and conventions.

## Files

- `AGENTS.md` — full canonical context
- `AGENTS.compact.md` — compact for ≤7B local models
- `context/` — raw source (Claude project JSON, memory block, latest plan)
- `adapters/` — pi, ollama, opencode, claude-code, generic
- `data/` — machine-readable JSON sidecars
- `source.json` — provenance metadata

## Re-extract

```bash
~/.ai/bin/claude-project-extract "/home/armcgrath/Documents/Personal/other/claude_data/data-c1562f5b-b11c-422f-a1bc-c8dd271c8f90-1781198536-1964baa8-batch-0000" --uuid 019dabdd-fe75-7467-8f50-8f3c5fc241cd
```

Idempotent. Re-run after the source changes.
