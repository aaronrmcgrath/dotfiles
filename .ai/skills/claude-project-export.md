---
name: claude-project-export
description: Extract a Claude data-export project into a vendor-agnostic, portable context bundle usable across pi, ollama, opencode, claude-code, and any markdown-aware AI tool.
---

# Claude Project → Portable Project Bundle

The skill documents **how to convert a Claude.ai project into a portable
context bundle** that works with any AI tool. There is an automated script
that does this end-to-end; this skill is the design doc for the pattern.

## When to use

You just exported your data from Claude.ai (Settings → Account → Export Data)
and want to keep working on the same projects in other AI tools (pi, ollama,
opencode, claude-code, anything that reads markdown).

## What a Claude data export looks like

After unzipping the export you get:

```
<export-dir>/
├── conversations.json        # every conversation
├── memories.json             # consolidated long-term memory, per project
├── users.json                # your account info
└── projects/
    └── <uuid>.json           # one file per Claude project
```

Each `projects/<uuid>.json` has:

- `name`, `description`, `created_at`, `updated_at`
- `docs[]` — uploaded/created project documents (versions, plans, etc.)
  - each doc has `filename`, `content`, `created_at`
- `prompt_template` — optional custom prompt

Each project may have a corresponding memory block in `memories.json` →
`project_memories[<uuid>]`.

## What "portable" means

A vendor-neutral bundle has these properties:

1. **Plain markdown** — every AI tool reads markdown
2. **YAML frontmatter** — parsers can extract metadata; renderers ignore it
3. **No Claude-specific assumptions** in the content itself
4. **Two sizes** — `AGENTS.md` (full) + `AGENTS.compact.md` (≤7B local models)
5. **JSON sidecars** for tools that want structured data
6. **Adapter docs** per target tool (pi, ollama, opencode, claude-code, generic)
7. **Provenance metadata** in `source.json` so the bundle is traceable back
   to the original Claude project UUID

## Canonical bundle structure

```
projects/<slug>/
├── AGENTS.md                    # full canonical context
├── AGENTS.compact.md            # compact for small local models
├── README.md                    # human-facing overview
├── CHANGELOG.md                 # version history
├── source.json                  # provenance (UUID, export dir, dates)
├── context/
│   ├── claude-project-<slug>.md  # raw source JSON (preserved)
│   ├── memory.md                 # verbatim project memory block
│   └── plan-latest.md            # newest versioned document
├── adapters/
│   ├── pi.md
│   ├── ollama.md
│   ├── opencode.md
│   ├── claude-code.md
│   └── generic.md
└── data/                        # machine-readable sidecars
    ├── devices.json
    ├── tasks.json
    └── network.json
```

## The automated flow (recommended)

```bash
# List what projects are in the export
~/.ai/bin/claude-project-extract --list <export-dir>

# Extract one project + register it in init.md
~/.ai/bin/claude-project-extract <export-dir> --uuid <uuid> --register

# Or extract all of them at once
~/.ai/bin/claude-project-extract <export-dir> --all --register
```

`--register` adds the bundle to `~/.ai/init.md` under "Active Projects" and
regenerates `~/AGENTS.md` so it appears in every pi session.

The script is **idempotent**: re-running it updates the bundle in place
without duplicating entries. If the project already lives in a bundle at a
different name, it reuses the existing location.

## The manual flow (when the script isn't enough)

If a project has unusual structure (no docs, no name, no description), do
the extraction by hand:

1. Read `projects/<uuid>.json` — note `name`, `description`, `docs[]`
2. Find the memory block in `memories.json → project_memories[<uuid>]`
3. Identify the "latest plan" — highest `created_at` among docs that look
   like plans (heuristic: filename contains "plan"/"summary"/"v\d+" OR
   body has "## Changelog" or "Project Plan")
4. Create the bundle directory and write all files following the canonical
   structure above
5. Register in `init.md` under "Active Projects" with an `@`-import

## Naming conventions

- **Slug:** kebab-case, ≤60 chars, derived from the Claude project name
  - "McLab (Homelab Project)" → `mclab-homelab-project`
  - "Noah's Roblox Game" → `noah-s-roblox-game`
- **Display name:** human-friendly, from bundle frontmatter `project:` field
  - Can be different from slug (e.g., slug `homelab-mclab`, display "McLab Homelab")
- **Purpose:** one-line description, from bundle frontmatter `purpose:` field
  - Used in the Active Projects table

## Frontmatter schema

```yaml
---
project: <Display Name>           # used in init.md table
purpose: <one-liner>              # used in init.md table
version: 1.0                      # bundle version
generated: 2026-MM-DD             # ISO date
source: claude-data-export        # or manual
source_uuid: <uuid>               # Claude project UUID, enables dedup
license: personal-use
compatibility:                    # target harnesses
  - pi-coding-agent
  - ollama
  - opencode
  - claude-code
  - any-markdown-aware-harness
---
```

## Versioning

- Bundle starts at `version: 1.0`
- Bump on significant content changes (e.g., new project plan version lands)
- Track changes in `CHANGELOG.md`

## Updating an existing bundle

```bash
# 1. Edit the canonical source
vim ~/.ai/projects/<slug>/AGENTS.md

# 2. Re-extract (skips if bundle already exists, just re-registers)
~/.ai/bin/claude-project-extract <export-dir> --uuid <uuid> --register
```

For the McLab bundle specifically, the canonical source of truth is
`context/homelab-plan-v8.md`. Update that file + AGENTS.md + data/*.json
together.

## Manual integration with `~/AGENTS.md`

If you don't want to use `--register`, you can wire a bundle manually by
appending an at-import line to `~/.ai/init.md`. The line should start
with the `@` symbol followed by the absolute path to the bundle's
`AGENTS.md` (e.g. for a bundle in `~/.ai/projects/<slug>/`, the path
is `~/.ai/projects/<slug>/AGENTS.md`).

Then `compile-ai-config` (re-run as needed) preserves the line verbatim
into `~/AGENTS.md`. pi resolves at-imports at runtime.

## Why this is good

- **Portable** — works with any markdown-aware tool
- **Self-contained** — each bundle has everything needed to onboard an AI
- **Traceable** — `source.json` records the original Claude project UUID
- **Idempotent** — script can be re-run safely
- **Composable** — bundles are independent, can be added/removed without
  affecting each other

## Related

- `bin/claude-project-extract` — the script
- `commands/claude-project.md` — pi slash command
- `init.md` — "Active Projects" registry
- `compile-ai-config` — regenerates `~/AGENTS.md` from `init.md`
