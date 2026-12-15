# 2 · Modding & backup

This is what we did, not the official instructions. Follow [jibo.guide](https://jibo.guide) and the [Jibo DFU Mod Toolkit](https://github.com/Jibo-Revival-Group/Jibo-DFU-Mod-Toolkit)'s own README, which are kept up to date. Commands below are theirs.

## Why not just recreate the old Wi-Fi?

Bringing back the old SSID would let Jibo associate, but stock firmware **drops Wi-Fi when it can't reach `api.jibo.com`** (toolkit README). The toolkit installs a fix for this when it writes Wi-Fi. (Our robot's software had no such check, so the fix had nothing to change.) So: **set the new Wi-Fi over USB**. A phone hotspot with the old name is at most a quick "does the radio still work" test.

## Pick a tool

| Tool | Use it when | Notes |
|------|-------------|-------|
| **Jibo DFU Mod Toolkit** (what we used) | You want a backup + int-developer + Wi-Fi and *nothing else* | DMG for macOS 15+ (Apple Silicon), or `./run.sh --gui` from source. Per-partition backups with SHA-256 + restore. |
| BEep (repo `BEetle`) | You want the 5x1 service | Same USB code, but its "Convert to 5x1" puts the robot on 5x1's cloud. **Skip Convert** for our project. |
| JiboAutoMod | Legacy | Linux-only ShofEL (usbdevfs); won't build on macOS. |

If recovery mode isn't seen: a direct **data** cable (no dock or hub), approve "Allow accessory to connect", then try **every port you have**. Only one port on one of our machines worked. After a failed read, start again from a full power-off. A Linux PC is the best-tested host.

## Step by step (DFU Mod Toolkit)

### 0. Prep
- Micro-USB **data** cable. Jibo on mains power throughout.
- ≥ 20 GB free. A full partition set is ~15–16 GB (eMMC = `0x1D60000` sectors ≈ 15.77 GB; skills partition alone 10.99 GB; var 500 MiB).
- Install: download `Jibo-DFU-macOS-arm64.dmg` from the toolkit's GitHub releases, or from source:
  ```bash
  xcode-select --install
  brew install python@3.12 python-tk@3.12 dfu-util libusb e2fsprogs
  cd Jibo-DFU-Mod-Toolkit
  JIBO_PYTHON="$(brew --prefix python@3.12)/bin/python3.12" ./run.sh --gui
  ```
  Native Terminal, Rosetta off, no sudo.

### 1. Enter RCM
Power Jibo fully off → open the hatch on the back of the head → plug USB → hold **button 1** (small RCM button, the lower one), press **button 2** (power), release. Success: face light stays on, **no chime**. Check: System Information → USB → Vendor `0x0955`, Product `0x7740` (NVIDIA APX).

### 2. Enter DFU (RAM loader, writes nothing)
GUI: **Enter DFU with ShofEL (RAM loader)** → wait for "DFU active; Jibo recovery loader ready" (USB ID becomes `0955:701a`).
CLI: `./run.sh detect` then `./run.sh enter-dfu-shofel --confirm-meerkat-rev02`.

### 3. Full backup — mandatory
GUI: **Backups → Back up every partition**. Output: `~/Jibo-Backups/<robot>/<UTC time>/` with `backup-set.json` + SHA-256 per image. Then **Backups → Saved backups → Check files**.
- Expect hours on a Mac (dfu-util path is slower than Linux).
- "USB-link timeout": power off, RCM → DFU again, retry (auto-slows reads).
- The calibration data in it is unique to *this* robot and irreplaceable.
- **Read everything at least twice and compare.** Two backups of our robot didn't match: his old storage gave slightly different answers in the same few places each time. The system partitions were perfect; the ones nobody had rewritten since the factory were not. We read those three times and kept the majority answer wherever they disagreed. Rewriting the settings partition made it read back exactly.

### 3b. Backup strategy — three layers
| Layer | What it covers | Tool | Restore |
|---|---|---|---|
| **1. Partition set** (primary) | Every GPT partition (system, `/usr/local`, var, `/opt`/skills...) with SHA-256 per image + `backup-set.json` | DFU Mod Toolkit, *Back up every partition* | *Backups → Restore partitions*: checks it's the same robot, partition layout, hashes, then writes only the partitions you tick and reads them back to verify |
| **2. Raw full eMMC dump** (insurance) | The whole chip, *including* the partition table and Boot0/Boot1, which layer 1 skips | JiboAutoMod / ShofEL on **Linux** — do this from a Linux PC: `./jibo_automod.sh --dump-only -o jibo-full-<date>.bin` (≈15–16 GB; check size ≈ 14–15 GB+) | `restore_emmc.py --image <file>` from the JiboRestore repo (sector-0 raw write, same robot only, last resort) |
| **3. Config snapshots** (every change) | Small, fast: settings we edit | Over SSH once modded: `ssh root@jibo 'tar czf - /var/jibo /var/etc /usr/local/etc' > snap-<date>.tgz` | Copy files back over SSH (`jibo-mount --rw` first) |

Rules: take layers 1 **and** 2 before the first write; take a layer 3 snapshot before every config change; keep two copies, encrypted (they contain voice and face enrollment and the robot's identity). Restoring only `var` from layer 1 reverts mode + Wi-Fi + our config edits on var.

### 4. int-developer mode + Wi-Fi
GUI: **Set mode and configure Wi-Fi** → mode `int-developer` → SSID + password twice → keep **"Show Wi-Fi status and IP on the boot screen"** checked → confirm → keep USB in until "verified".
CLI: `python3 jibo_dfu.py set-mode-wifi --mode int-developer --ssid 'Your network'`

What gets written (on the `var` partition, mounted at `/var`):
- `/var/jibo/mode.json` → `{"mode":"int-developer"}` (modes: normal, int-developer, developer, oobe)
- `/var/etc/wpa_supplicant.conf` → `network={ ssid=<hex> key_mgmt=WPA-PSK psk=<PBKDF2 hex> }` (same-SSID block replaced, others kept). WPA2, 8–63 char passwords; WPA3-only untested.
- `/var/etc/network/interfaces` post-up hooks, and a small display of Wi-Fi status and address on the boot screen. These are the toolkit's own GPL-3.0 files and they stay on the robot.

### 5. Boot and connect
Reset (R) → unplug USB → power on → green check with `Wi-Fi: connected to <net> · IP <addr>`.
```bash
ssh root@<jibo-ip>        # password: jibo
```
Then immediately give Jibo a **DHCP reservation** on your router and run [`hardening/bringup.sh`](../hardening/README.md). It installs your SSH key, turns password login off and closes every port but one.

int-developer mode also opens the developer ports used in [Robot interfaces](03-robot-interfaces.md) (8160 ROM, 8088 ASR, 8089 TTS).

## Changing Wi-Fi later
- Over SSH (verify): edit `/var/etc/wpa_supplicant.conf` in the same format (`wpa_passphrase "SSID" "pass"` produces a valid block), reboot.
- Or re-run **Add or update a Wi-Fi network** over USB.

## Security note
int-developer mode means root SSH with a known password, no firewall, and unauthenticated control sockets (ROM, ASR, TTS) on the network. Set the Wi-Fi to the **isolated, no-internet SSID** from the start, and run the [hardening](../hardening/README.md) immediately after the first SSH login.
