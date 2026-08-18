# /claude-project

Extract a Claude data-export project into a vendor-agnostic, portable
context bundle, and (optionally) register it in your `~/.ai/` config so
it shows up in every pi session.

## Usage

```
/claude-project list <export-dir>
/claude-project extract <export-dir> <project-uuid-or-substring> [--name <slug>] [--register]
/claude-project extract-all <export-dir> [--register]
/claude-project re-register
```

## What it does

For each project, this command:

1. Reads the project JSON from `<export-dir>/projects/<uuid>.json`
2. Finds the matching memory block in `<export-dir>/memories.json`
3. Identifies the "latest plan" (newest versioned document)
4. Generates a self-contained bundle in `~/.ai/projects/<slug>/`:
   - `AGENTS.md` (full context)
   - `AGENTS.compact.md` (for ≤7B local models)
   - `context/` (raw source, memory, latest plan)
   - `adapters/` (pi, ollama, opencode, claude-code, generic)
   - `data/` (JSON sidecars)
   - `source.json` (provenance)
   - `README.md`, `CHANGELOG.md`
5. If `--register`: rebuilds the "Active Projects" table in `~/.ai/init.md`
   and regenerates `~/AGENTS.md`

## Steps

1. If the user said `list`, run:
   ```bash
   ~/.ai/bin/claude-project-extract --list <export-dir>
   ```
   Then show the user the project list and ask which one(s) to extract.

2. If the user said `extract <export-dir> <id>`:
   - If `<id>` looks like a full UUID, pass it as `--uuid`
   - If it's a substring, look it up via `--list` first, then confirm
   - Pass `--register` if the user wants it in the global AGENTS.md

   ```bash
   ~/.ai/bin/claude-project-extract <export-dir> --uuid <uuid> --register
   ```

3. If the user said `extract-all`:
   ```bash
   ~/.ai/bin/claude-project-extract <export-dir> --all --register
   ```

4. If the user said `re-register`:
   - Just rebuild the Active Projects table from the current contents of
     `~/.ai/projects/`:
   ```bash
   ~/.ai/bin/claude-project-extract <existing-export-dir> --uuid <any-existing-uuid> --register
   ```
   (Re-running on an existing bundle re-registers without re-extracting.)

5. After extraction, tell the user:
   - Where the bundle is
   - Which `adapters/*.md` to read for their target tool
   - That it now appears in `~/AGENTS.md` (if registered)

## Defaults

- Bundle lives in `~/.ai/projects/<auto-slug>/`
- `--register` is the default for `extract` and `extract-all` (the user
  usually wants the bundle globally visible) — but respect an explicit
  no-`--register` request
- Don't re-extract a bundle that already exists; the script skips it
- Don't duplicate registry entries; the script rebuilds the table from disk

## Edge cases

- **Empty description / no docs:** the script still produces a working
  bundle, just with a "no description" placeholder
- **Slug collision:** if a bundle with the same UUID already exists at a
  different slug, the script reuses the existing location
- **Missing memory block:** bundle is still valid, just no `context/memory.md`
- **Source export moved or deleted:** `re-register` and `extract` both
  still work; the script reads from `~/.ai/projects/` for the table

## Related

- `bin/claude-project-extract` — the script this command wraps
- `skills/claude-project-export.md` — design doc for the pattern
- `init.md` (Active Projects section) — the registry
