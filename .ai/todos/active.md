---
title: Active Todo List
created: 2026-08-18
session: 2026-08-18-claude-data-extract
status: active
---

# Active Todo — 2026-08-18

> **Cross-session todo list.** Read at the start of any pi session.
> Most recent work: #2 (homelab cleanup). Update as items complete.

## Currently in progress

*(none — see Done below)*

## Done

**#1 — Finish the dotfiles / privacy / personal-projects conversation** ✅
- [x] Explain how bare repo + gitignore work together
- [x] Confirm personal content (conversations, memory) stays local
- [x] Per-bundle local git for diffs
- [x] Snapshot commit to public dotfiles repo (`e42c0de`)
- [x] User confirmation that the privacy model is acceptable
- [x] Add defense-in-depth gitignore entries (gh tokens, gpg keys, GPG, .pem/.key, Tailscale state, full Claude Code local state)
- *Skipped:* Tailscale+Syncthing for cross-device project bundle sync — mentioned, deferred (can be added as a Phase 9 to McLab later)

**#4 — Model landscape: cheapest/free, open-source, best, use cases** ✅
- [x] Identified MiniMax-M3 as the user's current pi default (Chinese AI company, frontier)
- [x] Cross-referenced Claude convs 138 & 143 for prior model research
- [x] Top 5 general + 5 categories with Hosted + Local columns
- [x] Real pricing from this universe (DeepSeek V3.2, Claude Sonnet 4.6, etc.)
- [x] $15-20/mo budget projection (~$8-12 realistic)
- [x] Saved to `~/.ai/todos/model-landscape-2026-08-18.md`
- [x] Added **multimodal section** (vision: MiniMax-M3/GPT-4o/Gemini 2.5 Pro, Qwen2-VL-7B local; audio: Gemini 2.5 Pro, Whisper local)
- [x] Added **disclaimer** at top: research only, not tested, re-visit quarterly
- [x] Added **Test log** section at bottom for the user to fill in as they go
- [x] Updated homelab `AGENTS.md` "Cost-conscious AI tooling" to point at the new doc
- *Skipped:* Update `commands/openrouter-status.md` — kept minimal (it's just a credit-check command, not a model-recommendation surface)

## Pending

**#2 — Clean up homelab + history-tracking** (partial — review done, strategy pending)
- [x] Review McLab bundle for stale content (2026-08-18: Dell Hyprland/kernel/RAM/local models/Tailscale refreshed; README + tasks.json summary synced)
- [x] Confirm per-bundle local git is being used (`git log` in each) — all 8 bundles have 1+ commits; homelab-mclab has 5 (most active)
- [ ] Decide on history-tracking strategy going forward:
  - Option A: rely on parent dotfiles history (simple, lower-fidelity)
  - Option B: per-bundle local git (in place — works, but submodule-aware commits are awkward)
  - Option C: single-file `git bundle` per bundle (binary history in one file, checkin-able but not auto-tracked)
- [ ] Document the chosen strategy in the bundle

**#3 — Machine capabilities: gaming + components research**
- [ ] Run capability check on this Dell (Fedora 43, i5-8250U, Intel UHD 620, 8 GB RAM)
  - Realistic gaming performance envelope on integrated graphics
  - What runs natively, what needs tweaking, what's a no-go
- [ ] Research gaming components / hardware (the user is thinking about a gaming PC build)
  - CPU options (AMD vs Intel current gen)
  - GPU options (NVIDIA vs AMD at various price points)
  - Linux compatibility notes (Wayland, drivers, anti-cheat)
  - Form factors (mid-tower, SFF, ITX)
  - Cooling, PSU, case considerations

**#5 — New projects using the extraction pattern**
- [ ] **Truck camper** (likely needs vehicle specs, build plans, weight/budget
  tracking, trip planning — TBD on what the project is)
- [ ] **Gaming PC build** (see #3 for research; this project is the build plan
  itself — components, BOM, compatibility checks, build log)
- [ ] **Writing software based on nvim + AI** (plugins, what exists, build
  from scratch vs assemble, focus on "simplicity and beauty" — see sub-task)
- [ ] **Simplicity + beauty + web/collaborative** writing tool research
  - What exists: Obsidian, Logseq, Foam, Tana, Anytype, Affine, AppFlowy,
    etc.
  - What nvim plugins exist for note-taking/writing: Neorg, vimwiki,
    Obsidian.nvim, etc.
  - Frankenstein vs from-scratch analysis
  - Where AI fits (autocomplete, refactor, semantic search, RAG over notes)
- [ ] Initialize each as a new `~/.ai/projects/<slug>/` bundle
  (use `claude-project-extract` pattern, or write a new-project starter
  for non-Claude sources)

**#6 — McLab execution: tackle the remaining phases on nights/weekends**
- [ ] Phase 0: #3 back up iMac (rsync), #4 install Debian 12 on iMac
- [ ] Phase 1: #5–#9 iMac server setup (SSH+Tailscale, Docker, Jellyfin)
- [ ] Phase 2: #10–#12 streaming clients
- [ ] Phase 3: #13–#16 Home Assistant + Fire HD dashboards
- [ ] Phase 5: #27 Samba NAS, #28 offsite backup rotation
- [ ] Phase 6: #29 Immich, #30 Navidrome, #31 Nextcloud eval, #32 Apple One audit
- [ ] Phase 7: #33–#44 Surface Pro 1 ops stack (Wazuh, Prometheus, Grafana,
  opencanary, Ansible)
- [ ] Phase 8: #45–#50 Ollama + Open WebUI on iMac
- (Phase 4 is complete; only optional #26 NVMe remains)

## Cross-references

- `~/.ai/projects/homelab-mclab/` — McLab bundle (current state: phase 4 done,
  phase 0/1 in progress)
- `~/.ai/bin/claude-project-extract --help` — for any new project extraction
- `~/AGENTS.md` — regenerated from `~/.ai/init.md` after every change
- `~/.ai/init.md` "Active Projects" section — the registry

## How to use this file

- Mark items `[x]` as you complete them
- Add new items at the bottom under a new heading (don't break the numbering
  of existing items; if an item splits, use `1a`, `1b`)
- Move items from "Currently in progress" → "Pending" → "Done" (move completed
  items to `done.md` when this list gets too long)
- Any session can read this file — it's referenced from `~/.ai/init.md`
