# 🏠 McGrath Home Lab — Project Plan

**Version:** 8.0
**Last Updated:** 2026-04-21

-----

## 📋 Changelog

### v8.0 — 2026-04-21

- ✅ MAJOR CORRECTION: Dell has **no Nvidia GPU** — Intel UHD 620 only (MX130 assumption was wrong)
- ✅ MAJOR CORRECTION: Dell CPU is **i5-8250U** (not i7 as previously assumed)
- ✅ MAJOR CORRECTION: Dell RAM is **8GB DDR4** (2x 4GB DIMMs, not 16GB)
- ✅ Distro pivot: **Fedora 43 + Hyprland** (not Pop!_OS + COSMIC) — installed and running
- ✅ Phase 4 complete: Fedora 43 installed, Hyprland 0.54.3 running on Wayland
- ✅ Phase 4 complete: Neovim 0.12.1 installed (manual binary — Fedora repos on 0.11.6)
- ✅ Phase 4 complete: Ghostty 1.3.1 set as default terminal
- ✅ Phase 4 complete: Dotfiles cloned (bare repo) and applied
- ✅ Phase 4 complete: Dev toolchain installed (Go, cargo, stylua, prettier, pint, gopls, intelephense)
- ✅ Phase 4 complete: wl-clipboard daemonized in shell config
- ✅ Removed Nvidia env vars from Hyprland config (not applicable — Intel only)
- ✅ Confirmed SDDM as login manager (GDM disabled)
- ✅ npm globals configured to ~/.npm-global (permission fix)
- ✅ cargo bin added to PATH (~/.cargo/bin)
- Updated Dell device map with confirmed hardware specs
- Updated storage plan: Dell OS row corrected (on HDD, no NVMe)
- Updated notes & decisions pending

### v7.0 — 2026-04-18

- ✅ Confirmed Dell internal storage: **1.8TB SATA HDD** (spinning)
- ✅ Confirmed Dell second storage slot: **empty** — open for NVMe SSD upgrade
- ✅ Confirmed Dell current OS: **Windows** (multi-partition layout visible via lsblk)
- ✅ Distro decision made: Pop!_OS 24.04 + COSMIC (preferred)
- ✅ Added fallback distro: Fedora 41 + Hyprland
- ✅ Noted wl-clipboard behavior: must be running as daemon for Alacritty clipboard on Wayland

### v6.0 — 2026-04-14

- ✅ MAJOR PIVOT: No SSD purchase — keeping 1TB internal HDD, reimaging with Debian 12
- ✅ Linux distro confirmed: Debian 12 (Bookworm)
- ✅ Storage strategy finalized: 1TB internal (OS + services) + 2TB external Seagate at `/mnt/media`
- ✅ LLM strategy confirmed: Mistral:7B locally via Ollama + OpenRouter API for heavier models
- ✅ Open WebUI as browser-based chat interface for local LLM
- ✅ Jellyfin library source: 200+ DVD/Blu-ray physical collection to be ripped to external drive
- ✅ SSD upgrade deferred — revisit if/when internal drive fails

### v5.0 — 2026-04-14

- ✅ Confirmed iMac CPU: **3.4 GHz Intel Core i7** (top-spec Mid-2011 model)
- ✅ Corrected iMac drive: **1TB SATA** (not 2TB)
- ✅ SMART status verified: **Verified** — healthy but space-constrained
- ✅ Confirmed OS: **macOS High Sierra 10.13.6**

### v4.0 — 2026-04-09

- ✅ Marked #1 complete: Pi 4 reconnected to Unifi network
- ✅ Marked #2 complete: iMac HDD diagnosed
- ✅ Pi-hole and Tailscale fully operational on Pi 4
- Added Phase 8 — Local LLM (Ollama) on iMac via Tailscale mesh

### v3.0 — 2026-04-07

- Corrected iMac model: Late 2012 → **Mid-2011 (A1312, MD063LL/A)**
- Added iMac HDD swap shopping list + warnings

### v2.0 — 2026-04-07

- Added Surface Pro 1 to Device Map
- Added Phase 7 — Surface Pro 1 Ops & Security Stack

### v1.0 — Initial

- Original project plan created

-----

## Vision

Build a self-hosted home lab ecosystem that reduces dependency on paid cloud services, centralizes media and smart home management, and gives full ownership of data — while keeping the Apple ecosystem intact for daily life on iPhone/iOS.

-----

## 🖥️ Device Map

### iMac 27" (Mid-2011, A1312) — **Primary Home Server**

- **Model:** MD063LL/A — confirmed from box label
- **Processor:** 3.4 GHz Intel Core i7 (top-spec 2011 variant)
- **RAM:** 12GB DDR3 1333 MHz (4 slots, all in use — max 32GB, upgrade optional)
- **GPU:** AMD Radeon HD 6970M 1024 MB
- **Display:** 27" (2560 x 1440) — occasional use only
- **Serial:** D25FN07VDMW8
- **Internal Storage:** 1TB SATA HDD — SMART: Verified (healthy, not failing)
- **External Storage:** 2TB Seagate USB — mounted at `/mnt/media` (Jellyfin library + NAS)
- **OS:** Debian 12 (Bookworm) — fresh install replacing macOS High Sierra
- **Role:** Primary home lab server — media, smart home, LLM, monitoring
- **Status:** 🟡 Needs backup + reimage before setup
- **Services:**
  - Jellyfin (media server — library on external `/mnt/media`)
  - Home Assistant (smart home hub)
  - Samba (NAS / file sharing)
  - Immich (self-hosted photo backup — iCloud alternative)
  - Navidrome (self-hosted music server)
  - Docker (containerizes all of the above)
  - Wazuh Server (security event collection + analysis)
  - Prometheus (metrics storage for all lab devices)
  - Ollama (local LLM — Mistral:7B to start)
  - Open WebUI (browser-based chat interface for Ollama)
  - OpenRouter API integration (offload heavy/specialized LLM requests)
- **Notes:**
  - SSH via Tailscale for day-to-day management
  - i7 handles 2–3 concurrent Jellyfin streams with ease
  - 1TB internal: OS + Docker + Mistral:7B (~150GB used, ~850GB free) — comfortable
  - External 2TB: full Jellyfin library + expandable with additional drives
  - SSD upgrade deferred — revisit if drive fails (data safe on external)

-----

### 💡 iMac Backup + Reimage Plan

> Before installing Debian 12, back up selectively — no need for full system clone.

**Step 1 — Backup (SSH copy to external drive):**

- `/Users/username/Documents`
- `/Users/username/Pictures`
- `/Users/username/Desktop`
- Any custom config files or project folders

**Step 2 — Install Debian 12:**

- Download Debian 12 Bookworm ISO
- Create bootable USB
- Boot iMac from USB (hold Option key on startup)
- Fresh install — wipe and format 1TB drive

**Step 3 — Post-install:**

- Set up SSH + Tailscale
- Install Docker + Docker Compose
- Mount external Seagate at `/mnt/media`
- Deploy services via Docker

**iFixit guide for reference (if internal drive ever needs replacing):**
[iMac Intel 27" EMC 2429 Hard Drive Replacement](https://www.ifixit.com/Guide/iMac+Intel+27-Inch+EMC+2429+Hard+Drive+Replacement/7555)

> ⚠️ **Future SSD upgrade note:** If internal drive ever fails, replacement requires OWC In-line Digital Thermal Sensor cable (2011 iMac specific) + 2.5"→3.5" adapter bracket. Samsung 860/870 EVO incompatible with this model.

-----

### Raspberry Pi 4 (8GB) — **Network Services**

- **OS:** Raspberry Pi OS (current)
- **Role:** Lightweight always-on network services
- **Status:** ✅ Online and healthy
- **Services:**
  - Pi-hole (network-wide ad blocking) ✅ running
  - Tailscale (VPN / remote access) ✅ running
- **Notes:**
  - Keep Pi lean — it's best at what it already does
  - Do NOT overload with heavy services

-----

### Dell Inspiron 15 7000 (7573, 2017) — **Personal Dev Laptop** *(UPDATED v8.0)*

- **OS:** Fedora 43 + Hyprland 0.54.3 (Wayland) ✅ Running
- **Role:** Daily driver for personal coding, tinkering, side projects
- **Status:** ✅ Fully set up and operational
- **Hardware (confirmed v8.0):**
  - CPU: Intel Core i5-8250U @ 1.60GHz (8 threads, up to 3.40GHz boost)
  - RAM: 8GB DDR4 (2x 4GB DIMMs — upgradeable to 32GB)
  - GPU: Intel UHD 620 only — no discrete GPU (MX130 assumption corrected)
  - Display: 15.6" FHD (1920x1080) touchscreen, 360° hinge
  - Storage slot 1: 1.8TB SATA HDD (OS installed here)
  - Storage slot 2: Empty — open for NVMe SSD upgrade
- **Installed Software:**
  - Hyprland 0.54.3 + Waybar + SDDM
  - Ghostty 1.3.1 (default terminal)
  - Neovim 0.12.1 (manual binary install — Fedora repos on 0.11.6)
  - tmux, wl-clipboard
  - Go, cargo, stylua, prettier, pint (Laravel), gopls, intelephense
  - Dotfiles (bare repo) from github.com/aaronrmcgrath/dotfiles
- **Use:**
  - Trippin development (Go/React/PostgreSQL)
  - Godot game dev
  - General Linux daily driver
  - Neovim + tmux + Ghostty workflow
- **LLM on Dell:**
  - CPU-only inference (no discrete GPU)
  - Suitable models: `phi3:mini`, `llama3.2:1b`, `tinyllama`
  - Heavy models (Mistral:7B+) served from iMac via Tailscale
- **Notes:**
  - Intel UHD 620 drives Wayland cleanly — no hybrid GPU complexity
  - wl-clipboard daemonized in shell config for Wayland clipboard support
  - npm globals in `~/.npm-global`, cargo bin in `~/.cargo/bin` — both in PATH
  - NVMe slot 2 empty — consider adding drive for OS separation in future

-----

### 💡 Dell wl-clipboard Auto-start

> Required for clipboard to work in terminal emulators on Wayland.

Add to `~/.bashrc` or `~/.zshrc`:

```bash
pgrep wl-copy > /dev/null || wl-paste --watch wl-copy &
```

-----

### Surface Pro 1 (Model 1514, 2013) — **Network/Security/Ops Monitor**

- **OS:** Debian 12 (Bookworm) — planned
- **Role:** Dedicated ops terminal and live monitoring dashboard
- **Status:** 🟡 Currently running Windows 10 — needs Linux install
- **Hardware:**
  - Intel Core i5-3317U (2 cores / 4 threads, up to 2.6GHz)
  - 4GB RAM (non-upgradeable)
  - 128GB SSD
  - 10.6" touchscreen
- **Services:**
  - Grafana (queries Prometheus on iMac)
  - Wazuh Agent (reports to iMac)
  - opencanary (honeypot — HA alerts on trigger)
  - Ansible (control node for iMac, Pi, Dell)
- **RAM Budget:**

  | Service             | Est. RAM   |
  |---------------------|------------|
  | Debian 12 (minimal) | ~400MB     |
  | Grafana             | ~200MB     |
  | Prometheus (agent)  | ~150MB     |
  | Wazuh agent         | ~100MB     |
  | opencanary          | ~50MB      |
  | Browser             | ~300MB     |
  | **Total**           | **~1.2GB** |

- **Notes:**
  - Wi-Fi (Marvell AVASTAR) may need firmware — keep USB dongle handy
  - Disable Secure Boot before install
  - Touchscreen works on Linux with correct setup

-----

### Amazon Fire HD 8 (8th Gen, 2018) x2 — **Home Assistant Dashboards**

- **OS:** Fire OS (stock)
- **Role:** Wall-mounted smart home control panels
- **Status:** 🟡 Needs Fully Kiosk Browser + HA setup
- **Notes:**
  - Fully Kiosk Browser via APK (~$7)
  - Wall mount brackets ~$10–15 each
  - Motion-activated screen wake

-----

### MacBook Air (2015) — **TBD / Kids Machine**

- **OS:** macOS Monterey (end of support) — Linux recommended
- **Status:** 🟡 Decision pending
- **Options:** Zorin OS or Linux Mint (both excellent for kids)

-----

## 📺 Jellyfin Client Map

| Location       | Device                   | Client                | iMac 27" as Server              |
|----------------|--------------------------|-----------------------|---------------------------------|
| Projector room | PS5                      | Jellyfin app          | ✅ Great                         |
| Living room    | PS4                      | Jellyfin app          | ✅ Fine                          |
| Parents' space | Sony Bravia Android TV   | Official Jellyfin app | ✅ Excellent                     |
| Bedroom        | Roku (current)           | Unofficial app        | ✅ Fine — iMac handles transcode |
| Bedroom        | Fire Stick 4K (optional) | Jellyfin app          | ✅ Great                         |
| Mobile         | iPhone / iPad            | Swiftfin              | ✅ Excellent                     |

-----

## 🗺️ Network Architecture (Target State)

```
Internet
└── Router / Unifi (UDR7)
    ├── Pi 4 (Pi-hole DNS → all devices) ✅
    ├── Pi 4 (Tailscale → remote access) ✅
    ├── iMac (Jellyfin, HA, Samba, Immich, Wazuh Server, Prometheus, Ollama, Open WebUI)
    │   └── /mnt/media → 2TB Seagate USB (Jellyfin library + NAS)
    ├── Surface Pro 1 (Grafana, Wazuh agent, opencanary, Ansible)
    ├── Dell (dev machine — Fedora 43 + Hyprland) ✅
    ├── Fire HD x2 (HA dashboards on WiFi)
    └── All streaming clients (PS5, PS4, Bravia, Fire Stick)

Tailscale Mesh:
    iPhone → Ollama/Open WebUI on iMac
    Surface → Ollama on iMac
    Dell → Ollama on iMac (heavy models — Dell CPU-only for light models)
    Any device → OpenRouter API (heavy LLM tasks)
```

-----

## 🗄️ Storage Plan

| Layer                | What                      | Where                        | Status             |
|----------------------|---------------------------|------------------------------|--------------------|
| OS + Services        | Debian 12, Docker, Ollama | iMac internal 1TB HDD        | 🟡 Reimage needed   |
| Primary media        | Movies, TV (200+ titles)  | 2TB Seagate USB `/mnt/media` | 🟡 Ripping needed   |
| NAS / file share     | Documents, backups        | Samba on iMac (external)     | 🟡 Pending setup    |
| Photos (working)     | iCloud Photos             | iCloud (current)             | ✅                  |
| Photos (backup)      | Important/favorites       | 2TB Seagate USB              | ⚠️ Single copy risk |
| Photos (self-hosted) | Immich on iMac            | iMac server                  | 🟡 Phase 6          |
| Cold backup          | All critical data         | Encrypted external, offsite  | 🟡 Build out        |
| Future expansion     | Media overflow            | Additional USB drive         | 🟡 When needed      |
| Dell OS + bulk       | Fedora 43 + projects      | 1.8TB SATA HDD (slot 1)      | ✅ In use           |
| Dell NVMe (optional) | OS separation             | NVMe SSD (slot 2 — empty)    | 🟡 Optional upgrade |

-----

## ✅ Task List (Prioritized)

### Phase 0 — Fix What's Broken

- [x] **#1** Reconnect Pi 4 to Unifi network ✅ Complete
- [x] **#2** Diagnose iMac HDD ✅ Complete (SMART verified, healthy, space-constrained)
- [ ] **#3** Back up iMac (SSH copy Documents, Photos, Desktop to external drive)
- [ ] **#4** Install Debian 12 (Bookworm) on iMac — fresh wipe of 1TB drive

### Phase 1 — iMac Server Setup

- [ ] **#5** Set up SSH + Tailscale on iMac
- [ ] **#6** Install Docker + Docker Compose
- [ ] **#7** Mount external Seagate at `/mnt/media`
- [ ] **#8** Deploy Jellyfin via Docker — point at `/mnt/media`
- [ ] **#9** Begin ripping DVD/Blu-ray collection to `/mnt/media`

### Phase 2 — Streaming Clients

- [ ] **#10** Install Swiftfin on iPhone + iPad
- [ ] **#11** Install Jellyfin app on PS5 + Sony Bravia
- [ ] **#12** ~Replace bedroom Roku~ — iMac handles transcoding

### Phase 3 — Home Assistant

- [ ] **#13** Deploy Home Assistant via Docker on iMac
- [ ] **#14** Set up Fire HD 8 tablets (Fully Kiosk APK)
- [ ] **#15** Build basic HA dashboard
- [ ] **#16** Wall mount Fire HD 8 tablets

### Phase 4 — Dell Dev Machine ✅ Complete *(v8.0)*

- [x] **#17** Confirm Dell storage: 1.8TB SATA HDD (slot 1), slot 2 empty ✅
- [x] **#18** Confirm distro: Fedora 43 + Hyprland ✅ (pivoted from Pop!_OS)
- [x] **#19** Install Fedora 43 on Dell ✅
- [x] **#20** Install Hyprland + SDDM ✅ Running on Wayland
- [x] **#21** Set Ghostty as default terminal ✅
- [x] **#22** Install Neovim 0.12.1 ✅ (manual binary)
- [x] **#23** Install wl-clipboard + add auto-start to shell config ✅
- [x] **#24** Set up dev toolchain (Go, cargo, stylua, prettier, pint, gopls, intelephense) ✅
- [x] **#25** Clone dotfiles from github.com/aaronrmcgrath/dotfiles ✅
- [ ] **#26** (Optional) Purchase NVMe SSD for slot 2 — OS/project separation

### Phase 5 — NAS + Backups

- [ ] **#27** Set up Samba on iMac for local NAS
- [ ] **#28** Set up encrypted offsite backup (quarterly rotation)

### Phase 6 — Decouple from Apple (Optional / Long Term)

- [ ] **#29** Deploy Immich for self-hosted photo library
- [ ] **#30** Deploy Navidrome for self-hosted music
- [ ] **#31** Evaluate Nextcloud for documents/files
- [ ] **#32** Assess Apple One subscription — what can be dropped?

### Phase 7 — Surface Pro 1: Ops & Security Stack

- [ ] **#33** Disable Secure Boot on Surface Pro 1
- [ ] **#34** Install Debian 12 on Surface Pro 1
- [ ] **#35** Fix Wi-Fi (Marvell AVASTAR firmware) — USB dongle fallback
- [ ] **#36** Install Tailscale on Surface Pro 1
- [ ] **#37** Deploy Prometheus on iMac + configure exporters
- [ ] **#38** Deploy Wazuh Server on iMac via Docker
- [ ] **#39** Install Wazuh Agent on Surface Pro 1
- [ ] **#40** Install Grafana on Surface Pro 1 — connect to iMac Prometheus
- [ ] **#41** Deploy opencanary on Surface Pro 1 — configure HA alerts
- [ ] **#42** Install Ansible on Surface Pro 1 — write playbooks for iMac + Pi + Dell
- [ ] **#43** Build Grafana ops dashboard
- [ ] **#44** Configure touchscreen kiosk mode (optional)

### Phase 8 — Local LLM via Ollama

- [ ] **#45** Install Ollama on iMac
- [ ] **#46** Pull Mistral:7B model

  ```bash
  ollama pull mistral:7b
  ```

- [ ] **#47** Configure Ollama to listen on Tailscale interface

  ```bash
  # /etc/systemd/system/ollama.service under [Service]:
  Environment="OLLAMA_HOST=0.0.0.0"
  systemctl daemon-reload && systemctl restart ollama
  ```

- [ ] **#48** Deploy Open WebUI via Docker

  ```bash
  docker run -d \
    --name open-webui \
    -p 3000:8080 \
    -e OLLAMA_BASE_URL=http://localhost:11434 \
    -v open-webui:/app/backend/data \
    ghcr.io/open-webui/open-webui:main
  ```

- [ ] **#49** Configure OpenRouter API key in Open WebUI for heavy/external model requests
- [ ] **#50** Test access from iPhone + other Tailscale devices

-----

## 💡 Notes & Decisions Pending

- MacBook Air fate: kids machine (Zorin OS or Linux Mint) — **decision open**
- Dell NVMe: slot 2 empty — optional upgrade for OS/project separation
- Dell RAM: 8GB — upgradeable to 32GB if needed down the road
- Bedroom Roku: Fire Stick 4K upgrade still optional
- iMac RAM: 12GB → 32GB upgrade (~$60–80) — optional, do during any future HDD swap
- SSD upgrade (iMac): deferred — revisit if 1TB drive fails; data safe on external Seagate
- Physical media: DVD vs Blu-ray ripping workflow TBD (depends on optical drive availability)
- Ollama model expansion: start with Mistral:7B on iMac; Dell limited to small models (CPU-only)
- wl-clipboard: must be daemonized on Wayland — baked into dotfiles ✅
