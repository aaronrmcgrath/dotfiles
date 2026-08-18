# iMac Shutdown Hang — Context Note

**Date:** 2026-04-16
**Related to:** Phase 0 / iMac diagnosis

---

## The Symptom

iMac never shuts down or restarts cleanly on its own. On shutdown/restart, the screen goes black and only the mouse cursor is visible — machine hangs indefinitely until the power button is held to force off.

Previously attributed to potential HDD failure (found this in online research), but SMART status came back **Verified** — drive is healthy.

---

## Current Assessment

**Not the HDD.** Three more likely culprits:

1. **Hung process/daemon (most likely)** — macOS sends a terminate signal to all processes on shutdown. If any process doesn't respond, macOS waits forever. Likely suspects: iCloud daemon, Spotlight re-indexing a nearly-full drive, or a misbehaving app.

2. **GPU/display driver hang** — The AMD Radeon HD 6970M in the Mid-2011 iMac is known to cause issues on High Sierra. A GPU driver hang during the display handoff at shutdown produces exactly this symptom.

3. **Filesystem not unmounting cleanly** — Drive is 87.5% full and under constant I/O pressure. macOS may stall trying to flush writes on shutdown.

---

## Why It Doesn't Matter for the Plan

This is a **macOS problem, not a hardware problem.** It goes away when Debian 12 is installed (Phase 0, task #4). Systemd handles shutdown with per-service timeouts and moves on — this behavior won't follow us to Linux.

---

## If You Want to Verify Before the Reimage

SSH in from another device on the network while the machine is hung and run:

```bash
sudo shutdown -h now
```

If it shuts down cleanly via SSH but not via the GUI → confirms GPU/display driver issue in macOS, not disk. Either way, the fix is the same: reimage.

---

## Next Step

No action needed on this issue specifically. Proceed with **Phase 0, task #3** (back up iMac) and **task #4** (install Debian 12). The shutdown hang resolves itself.