---
project: McLab Homelab
purpose: McGrath home lab — devices, services, current state, decision log
version: 1.0
generated: 2026-05-01
source: claude-data-export
source_uuid: 019d4b5d-472e-74d9-b945-09d993a80db7
license: personal-use
compatibility:
  - pi-coding-agent
  - ollama
  - opencode
  - claude-code
  - any-markdown-aware-harness
---

# McLab Homelab — Project Context

> **Portable project context for the McGrath home lab.** Drop this file into any AI
> tool that accepts markdown context. See `README.md` for adapter instructions per tool.
> For small local models (≤7B), use `AGENTS.compact.md` instead.

## TL;DR

Self-hosted home lab: iMac 27" (Mid-2011) reimaged to Debian 12 as primary server,
Raspberry Pi 4 for Pi-hole + Tailscale, Dell Inspiron 7573 on Fedora 43 + Hyprland
as dev machine, Surface Pro 1 planned as ops/monitoring terminal. Network of
self-hosted services: Jellyfin, Home Assistant, Immich, Navidrome, Samba, Ollama
(local LLM via Tailscale), Prometheus, Wazuh, Grafana. Goal: reduce cloud
dependency, keep Apple ecosystem for daily mobile use.

**Current state:** Phase 4 (Dell dev machine) complete. iMac reimage in progress.

---

## Device Map

| Device | Role | OS | Status |
|---|---|---|---|
| iMac 27" (Mid-2011, A1312) | Primary server | macOS HS → Debian 12 | 🟡 Reimage pending |
| Raspberry Pi 4 (8GB) | DNS + VPN | Raspberry Pi OS | ✅ Online |
| Dell Inspiron 15 7573 (2017) | Dev laptop | Fedora 43 + Hyprland | ✅ Complete |
| Surface Pro 1 (2013) | Ops terminal | Win 10 → Debian 12 | 🟡 Pending install |
| MacBook Air (2015) | Kids machine | macOS Monterey | 🟡 Decision open |
| Fire HD 8 ×2 | HA dashboards | Fire OS | 🟡 Setup needed |
| UniFi Dream Router 7 | Router/controller | UniFi OS | ✅ |

### iMac 27" (Mid-2011, A1312) — Primary Server

- **Serial:** D25FN07VDMW8 — **Model:** MD063LL/A
- **CPU:** 3.4 GHz Intel Core i7 (top-spec 2011 variant)
- **RAM:** 12 GB DDR3 1333 MHz (4 slots, max 32 GB)
- **GPU:** AMD Radeon HD 6970M 1024 MB
- **Storage:** 1 TB SATA HDD (internal) + 2 TB Seagate USB at `/mnt/media`
- **SMART:** Verified — healthy, space-constrained (87.5% full)
- **Current OS:** macOS High Sierra 10.13.6
- **Target OS:** Debian 12 (Bookworm)
- **Known issue:** Shutdown hang (black screen, mouse only) — likely GPU/driver,
  not disk. Resolves post-reimage to Linux (systemd handles with per-service timeouts).

**Services (planned, post-reimage):**

- Jellyfin (media server, library on `/mnt/media`)
- Home Assistant (smart home hub)
- Samba (NAS / file sharing)
- Immich (iCloud Photos alternative)
- Navidrome (music server)
- Docker (hosts all of the above)
- Wazuh Server (security event collection)
- Prometheus (metrics)
- Ollama (local LLM — Mistral:7B to start)
- Open WebUI (browser chat for Ollama)
- OpenRouter API integration (heavy LLM offload)

### Raspberry Pi 4 (8GB) — Network Services

- **OS:** Raspberry Pi OS
- **Services:** Pi-hole ✅, Tailscale ✅
- **Note:** Keep lean. No heavy services.

### Dell Inspiron 15 7573 (2017) — Dev Laptop ✅

- **CPU:** Intel Core i5-8250U (4C/8T, 1.60 GHz base, 3.40 GHz boost)
- **RAM:** 8 GB DDR4-2400 (2× 4 GB SK Hynix HMA851S6AFR6N-UH, max 32 GB)
- **GPU:** Intel UHD 620 only (no discrete — earlier MX130 assumption was wrong)
- **Storage:** 1.8 TB SATA HDD (slot 1, OS, LUKS → btrfs) + empty NVMe slot (slot 2)
- **OS:** Fedora 43 + Hyprland 0.56.2 (Wayland) + SDDM, kernel 7.1.8
- **Full disk encryption enabled**
- **Tailscale:** active (mesh IP 100.108.6.87)

**Installed:** Neovim 0.12.1 (manual binary), Ghostty 1.3.1, tmux, wl-clipboard,
Go, cargo, stylua, prettier, pint, gopls, intelephense, dotfiles (bare git repo
from github.com/aaronrmcgrath/dotfiles).

**LLM on Dell:** CPU-only — small models only. **Current install** (see
`~/.pi/agent/models.json` for source of truth):
- `qwen2.5-coder:1.5b-fast` (ctx 2k, max 1k) — autocomplete only
- `qwen2.5-coder:1.5b` (ctx 32k, max 2k)
- `qwen2.5-coder:7b` (ctx 32k, max 2k) — best local ceiling
- `llama3.2:3b` (ctx 8k, max 2k)

~~Previously installed:~~ ~~`phi3:mini`~~, ~~`llama3.2:1b`~~, ~~`tinyllama`~~,
~~`qwen2.5:3b`~~. (Kept as strikethrough for diff/audit history; see
`~/.pi/agent/models.json` for what is *actually* pulled.)

Heavy models served from iMac via Tailscale (planned, Phase 8).

### Surface Pro 1 (2013, Model 1514) — Ops Terminal (planned)

- **CPU:** Intel Core i5-3317U (2C/4T, up to 2.6 GHz)
- **RAM:** 4 GB (non-upgradeable)
- **Storage:** 128 GB SSD
- **Planned OS:** Debian 12
- **Services:** Grafana, Wazuh Agent, opencanary, Ansible control node
- **RAM budget:** ~1.2 GB / 4 GB total
- **Gotcha:** Wi-Fi (Marvell AVASTAR) may need firmware; USB dongle fallback.
  Disable Secure Boot before install.

### MacBook Air (2015) — TBD

- macOS Monterey (end of support). Likely kids' machine on Zorin OS or Linux Mint.

### Amazon Fire HD 8 (8th Gen, 2018) ×2 — HA Dashboards

- Fire OS stock + Fully Kiosk Browser APK (~$7) + wall mount brackets (~$10–15 each).

---

## Network Architecture

```
Internet
└── UniFi Dream Router 7 (UDR7)
    ├── Pi 4 (Pi-hole DNS → all devices) ✅
    │   └── Tailscale ✅ (100.118.139.128, active; direct via LAN)
    ├── iMac (Jellyfin, HA, Samba, Immich, Wazuh Server, Prometheus,
    │          Ollama, Open WebUI, OpenRouter bridge)
    │   └── /mnt/media → 2 TB Seagate USB
    ├── Surface Pro 1 (Grafana, Wazuh agent, opencanary, Ansible)
    ├── Dell (dev machine — Fedora 43 + Hyprland 0.56.2) ✅
    │   └── Tailscale ✅ (100.108.6.87)
    ├── Fire HD ×2 (HA dashboards on WiFi)
    └── Streaming clients (PS5, PS4, Sony Bravia, Fire Stick)

Tailscale mesh (current nodes, 2026-08-18):
    Pi 4         100.118.139.128  ✅ active; direct (LAN)
    Dell         100.108.6.87     ✅ online
    iMac         (planned, post-reimage)
    Surface      (planned, post-install)
    iPhone       (offline at last check)
    MacBook Air  (offline, last seen ~78d ago)

Mesh routing notes:
    iPhone → Ollama/Open WebUI on iMac
    Surface → Ollama on iMac
    Dell → Ollama on iMac (heavy) / local CPU (light)
    Any device → OpenRouter API (heavy/external LLM)
```

---

## Storage Plan

| Layer | What | Where | Status |
|---|---|---|---|
| OS + services | Debian 12, Docker, Ollama | iMac 1 TB HDD | 🟡 Reimage |
| Media | 200+ DVD/Blu-ray rips | 2 TB Seagate USB `/mnt/media` | 🟡 Ripping |
| NAS | Documents, backups | Samba on iMac (external) | 🟡 Setup |
| Photos (working) | iCloud Photos | iCloud | ✅ |
| Photos (backup) | Important/favorites | 2 TB Seagate USB | ⚠️ Single copy |
| Photos (self-hosted) | Immich on iMac | iMac server | 🟡 Phase 6 |
| Cold backup | All critical data | Encrypted external, offsite | 🟡 Build out |
| Dell OS + bulk | Fedora 43 + projects | 1.8 TB SATA HDD (slot 1) | ✅ |
| Dell NVMe (opt) | OS separation | NVMe SSD (slot 2 empty) | 🟡 Optional |

---

## Task List (Current)

### Phase 0 — Pre-flight
- [x] #1 Reconnect Pi 4 to Unifi
- [x] #2 Diagnose iMac HDD (SMART verified)
- [ ] #3 Back up iMac (rsync Docs, Photos, Desktop → Seagate on Pi)
- [ ] #4 Install Debian 12 (Bookworm) on iMac — fresh wipe

### Phase 1 — iMac Server
- [ ] #5 SSH + Tailscale on iMac
- [ ] #6 Docker + Compose
- [ ] #7 Mount external Seagate at `/mnt/media`
- [ ] #8 Deploy Jellyfin (point at `/mnt/media`)
- [ ] #9 Begin ripping physical media

### Phase 2 — Streaming Clients
- [ ] #10 Swiftfin on iPhone/iPad
- [ ] #11 Jellyfin app on PS5 + Sony Bravia

### Phase 3 — Home Assistant
- [ ] #13 Deploy HA via Docker on iMac
- [ ] #14 Fire HD 8 setup (Fully Kiosk APK)
- [ ] #15 Basic HA dashboard
- [ ] #16 Wall mount Fire HD 8s

### Phase 4 — Dell Dev Machine ✅ COMPLETE
- [x] #17–25 All Dell setup tasks
- [ ] #26 (Optional) NVMe SSD for slot 2

### Phase 5 — NAS + Backups
- [ ] #27 Samba on iMac
- [ ] #28 Encrypted offsite backup (quarterly rotation)

### Phase 6 — Decouple from Apple
- [ ] #29 Immich
- [ ] #30 Navidrome
- [ ] #31 Nextcloud evaluation
- [ ] #32 Apple One audit

### Phase 7 — Surface Pro 1 Ops Stack
- [ ] #33 Disable Secure Boot
- [ ] #34 Install Debian 12
- [ ] #35 Fix Wi-Fi (firmware or USB dongle)
- [ ] #36 Tailscale on Surface
- [ ] #37 Prometheus on iMac + exporters
- [ ] #38 Wazuh Server on iMac via Docker
- [ ] #39 Wazuh Agent on Surface
- [ ] #40 Grafana on Surface → iMac Prometheus
- [ ] #41 opencanary on Surface → HA alerts
- [ ] #42 Ansible on Surface (playbooks for iMac, Pi, Dell)
- [ ] #43 Grafana ops dashboard
- [ ] #44 Touchscreen kiosk mode (optional)

### Phase 8 — Local LLM (Ollama)
- [ ] #45 Install Ollama on iMac
- [ ] #46 `ollama pull mistral:7b`
- [ ] #47 Bind Ollama to Tailscale interface
  (`OLLAMA_HOST=0.0.0.0` in systemd unit)
- [ ] #48 Deploy Open WebUI via Docker
- [ ] #49 OpenRouter API key in Open WebUI
- [ ] #50 Test access from iPhone + Tailscale devices

---

## Decisions & Constraints

### Resolved
- **iMac storage:** Keep 1 TB HDD, no SSD purchase (data on external anyway)
- **iMac OS:** Debian 12 (not Ubuntu)
- **LLM strategy:** Mistral:7B local on iMac + OpenRouter API for heavy
- **Jellyfin UI:** Open WebUI for LLM, Swiftfin for mobile
- **Dell distro:** Fedora 43 + Hyprland (pivoted from Pop!_OS + COSMIC)
- **Dell hardware confirmed:** i5-8250U, Intel UHD 620 only, 8 GB DDR4
- **Backup method:** rsync over scp (`-avh --progress`), trailing slash matters

### Pending
- MacBook Air fate (kids' machine — Zorin or Mint)
- Dell NVMe slot 2 (optional upgrade)
- Bedroom Roku replacement (Fire Stick 4K?)
- iMac RAM upgrade (12 → 32 GB, ~$60–80, optional)
- Physical media ripping workflow (DVD vs Blu-ray)
- Ollama model expansion (start Mistral:7B, add as needed)
- Seagate reformat (exFAT vs NTFS-3g on Debian)
- Gitea vs Forgejo for self-hosted Git

### Hard Constraints
- Tailscale `active; direct` = LAN; `active; relay` = DERP routing
- US Mobile CGNAT forces DERP relay on cellular — work around with Tailscale
  "accept all traffic" or use local IP for transfers
- Ollama belongs on iMac (RAM/GPU headroom), NOT on Pi
- `wl-clipboard` requires `wl-paste --watch wl-copy &` daemon on Wayland
- iCloud Photos backup via filesystem rsync (no app export needed)
- HDD SMART "Verified" rules out disk failure (iMac shutdown hang = GPU/driver)
- Hyprpaper: `~` in config paths breaks IPC parser — use absolute paths
- tmux server survives terminal process death (expected, not a bug)
- Homelab spec is versioned (v1–v8) with changelog preserved — never delete prior

---

## Communication Style for AI Agents

When working on this project with the user:

- **Terminal-first, copy-paste-ready commands.** Code blocks > prose.
- **Be direct, acknowledge errors fast.** He pushes back when instructions are wrong —
  correct yourself, don't re-explain.
- **Warn about gotchas upfront.** He'd rather know a footgun exists before stepping on it.
- **Reference the versioned plan.** Tasks are numbered (e.g., "#8 Deploy Jellyfin").
  Cross-reference before advising.
- **Iterative correction expected.** Treat user feedback as a forcing function for
  spec updates.
- **Cost-conscious AI tooling.** Pi (via OpenRouter) uses MiniMax-M3 by default.
  See `~/.ai/todos/model-landscape-2026-08-18.md` for the full routing table:
  DeepSeek V3.2 for cost-efficient default, MiniMax-M3 / Claude Sonnet for
  quality, DeepSeek-R1 for reasoning. Local Ollama on iMac + Dell for
  fully-private tasks.

---

## Quick Commands

```bash
# Verify services across the mesh (run from any Tailscale device)
ssh imac.tail<id>.ts.net "docker ps --format 'table {{.Names}}\t{{.Status}}'"
ssh pi.tail<id>.ts.net "pihole status"

# Ollama on iMac (after Phase 8)
ssh imac.tail<id>.ts.net "ollama list"

# Open WebUI
http://imac.tail<id>.ts.net:3000

# Jellyfin
http://imac.tail<id>.ts.net:8096

# Pi-hole admin
http://pi.tail<id>.ts.net/admin
```

---

## Cross-references

- `context/homelab-plan-v8.md` — full v8 plan (canonical)
- `context/homelab-plan-changelog.md` — v1→v8 changelog summary
- `context/imac-hdd-notes.md` — iMac shutdown hang diagnosis
- `context/memory.md` — full project memory dump from Claude
- `context/conversations/` — 39 homelab-related conversation transcripts (876 KB)
  - `INDEX.md` — by-topic + chronological index
  - `decisions.md` — decision log extracted heuristically
  - `YYYY-MM-DD_<slug>.md` — individual conversations
- `data/devices.json` — machine-readable device inventory
- `data/tasks.json` — machine-readable task list
- `data/network.json` — machine-readable network topology
- `adapters/*.md` — tool-specific usage instructions

## Deeper context (load only if needed)

For routine Q&A, `AGENTS.md` (this file) is enough. For deeper
investigation, the raw conversation archive in `context/conversations/`
has the full chat history of every homelab-related session, including
the troubleshooting, dead-ends, and "actually never mind" moments that
never made it into the plan.

`context/conversations/INDEX.md` is the right starting point — it groups
all 39 conversations by topic (imac, pi, dell, surface, jellyfin, ha, llm,
nas, net, mclab-plan) and provides links to each.

`context/conversations/decisions.md` is a heuristic extraction of
decision-language from the assistant's responses. **It's noisy** (the
extractor is loose) — treat it as a starting point for grep, not as
ground truth.
