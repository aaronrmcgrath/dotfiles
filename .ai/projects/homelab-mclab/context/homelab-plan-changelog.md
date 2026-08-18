# McLab Plan Changelog (v1 → v8)

**Source:** Claude data export, project `019d4b5d-472e-74d9-b945-09d993a80db7`
**Date range:** 2026-04-01 → 2026-04-21
**Latest:** v8.0 (2026-04-21)

## v8.0 — 2026-04-21
- **MAJOR CORRECTION:** Dell has no Nvidia GPU — Intel UHD 620 only
  (MX130 assumption was wrong).
- **MAJOR CORRECTION:** Dell CPU is i5-8250U (not i7).
- **MAJOR CORRECTION:** Dell RAM is 8 GB DDR4 (2×4 GB, not 16 GB).
- **Distro pivot:** Fedora 43 + Hyprland (not Pop!_OS + COSMIC) — installed and running.
- Phase 4 complete: Fedora 43, Hyprland 0.54.3 on Wayland, Neovim 0.12.1, Ghostty 1.3.1,
  dotfiles, dev toolchain, wl-clipboard daemonized.
- Removed Nvidia env vars from Hyprland config (not applicable — Intel only).
- Confirmed SDDM as login manager (GDM disabled).
- npm globals → `~/.npm-global`; cargo bin → PATH.
- Updated Dell device map and storage plan (OS on HDD, no NVMe).

## v7.0 — 2026-04-18
- Confirmed Dell storage: 1.8 TB SATA HDD + empty NVMe slot.
- Confirmed Dell OS: Windows (multi-partition).
- Distro decision: Pop!_OS 24.04 + COSMIC (later overridden in v8).
- Fallback distro: Fedora 41 + Hyprland.
- Noted wl-clipboard daemon requirement for Alacritty on Wayland.

## v6.0 — 2026-04-14
- **MAJOR PIVOT:** No SSD purchase — keep 1 TB HDD, reimage with Debian 12.
- Storage finalized: 1 TB internal + 2 TB Seagate at `/mnt/media`.
- LLM strategy confirmed: Mistral:7B locally + OpenRouter for heavy.
- Open WebUI as LLM chat interface.
- Jellyfin library source: 200+ DVD/Blu-ray rips on external.
- SSD upgrade deferred.

## v5.0 — 2026-04-14
- Confirmed iMac CPU: 3.4 GHz i7 (top-spec Mid-2011).
- Corrected iMac drive: 1 TB SATA (not 2 TB).
- SMART status: Verified — healthy but space-constrained.
- Confirmed macOS High Sierra 10.13.6.

## v4.0 — 2026-04-09
- #1 complete: Pi 4 reconnected to Unifi.
- #2 complete: iMac HDD diagnosed.
- Pi-hole + Tailscale fully operational on Pi 4.
- Added Phase 8 — Local LLM (Ollama) on iMac via Tailscale.

## v3.0 — 2026-04-07
- Corrected iMac model: Late 2012 → **Mid-2011 (A1312, MD063LL/A)**.
- Added iMac HDD swap shopping list + warnings.

## v2.0 — 2026-04-07
- Added Surface Pro 1 to device map.
- Added Phase 7 — Surface Pro 1 Ops & Security Stack.

## v1.0 — Initial (2026-04-01)
- Original project plan with iMac, Pi 4, Dell, Fire HD 8, MacBook Air.
- 7 phases originally; expanded to 8 by v4.
