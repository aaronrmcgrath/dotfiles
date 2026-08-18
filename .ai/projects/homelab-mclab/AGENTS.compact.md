---
project: mclab-homelab
version: 1.0
variant: compact
target-models: [ollama:phi3:mini, ollama:llama3.2:1b, ollama:tinyllama, ollama:qwen2.5:3b, ollama:mistral:7b]
approx-tokens: 900
---

# McLab Homelab — Compact Context

## What this is
Self-hosted home lab. Goal: reduce cloud dependency, keep Apple for mobile.
Operator: Aaron. Direct, terse, terminal-first.

## Devices

| Device | Role | OS | State |
|---|---|---|---|
| iMac 27" (Mid-2011) | Primary server | macOS HS → Debian 12 | 🟡 Reimage |
| Pi 4 (8GB) | DNS + VPN | Pi OS | ✅ |
| Dell Inspiron 7573 | Dev laptop | Fedora 43 + Hyprland | ✅ |
| Surface Pro 1 (4GB) | Ops/monitoring | Win10 → Debian 12 | 🟡 Pending |
| MacBook Air 2015 | TBD / kids | macOS Monterey | 🟡 Open |
| Fire HD 8 ×2 | HA dashboards | Fire OS | 🟡 Setup |

iMac: i7 3.4 GHz, 12 GB DDR3, 1 TB HDD + 2 TB Seagate USB `/mnt/media`,
Radeon HD 6970M. Shutdown hang is GPU/driver, not disk — resolves on Linux.

Dell: i5-8250U, 8 GB DDR4, Intel UHD 620 (no Nvidia!), 1.8 TB HDD,
Fedora 43 + Hyprland 0.54.3, Neovim 0.12.1, Ghostty 1.3.1, dotfiles bare repo.

## Services (target)
Jellyfin, Home Assistant, Samba, Immich, Navidrome, Docker, Prometheus,
Wazuh, Grafana, opencanary, Ansible, Ollama (Mistral:7B), Open WebUI,
OpenRouter bridge. All on iMac except HA dashboards (Fire HD), monitoring
(Surface), and network services (Pi).

## Network
Internet → UniFi UDR7 → all devices. Tailscale mesh for remote + service access.
Pi-hole on Pi for DNS. Ollama exposed on Tailscale interface.

## Current task
- Phase 0: #3 back up iMac via rsync, #4 install Debian 12
- Phase 7: Surface Pro 1 ops stack (next big chunk)
- Phase 8: Ollama on iMac + Open WebUI

## Style
- Copy-paste-ready commands
- Reference task numbers (e.g. "#8 Deploy Jellyfin")
- Warn about gotchas
- Acknowledge errors fast, don't re-explain
- Use Tailscale hostnames: `imac.tail<id>.ts.net`, `pi.tail<id>.ts.net`

## Key gotchas
- US Mobile CGNAT forces Tailscale DERP relay on cellular
- `wl-clipboard` needs `wl-paste --watch wl-copy &` daemon
- Hyprpaper breaks on `~` paths — use absolute
- Ollama belongs on iMac (RAM/GPU), NOT on Pi
- rsync over scp for big transfers; trailing slash on source matters
- iCloud Photos backup via filesystem rsync, no app export

## Files in this bundle
- `AGENTS.md` — full version (use this when context budget allows)
- `context/` — raw v1–v8 plan + memory dump
- `adapters/` — how to use with pi, ollama, opencode, claude-code
- `data/` — JSON sidecars (devices, tasks, network)

For deeper detail on any device, service, or task, ask the operator to
share `AGENTS.md` instead.
