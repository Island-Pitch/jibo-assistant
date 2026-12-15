# 6 · Recovery & troubleshooting

## Golden rules
1. **Full backup before any write**, verified with *Check files*. Keep two copies on two machines.
2. Never unplug or quit during a transfer. Interrupted flash → leave Jibo in DFU and rerun the same operation.
3. Never restore another robot's backup (calibration is per-robot; the toolkit refuses it anyway).
4. Never use a var-only backup as your only backup, and avoid the "flash without calibration" option.

## Restore
- **DFU Mod Toolkit** (preferred): Backups → Restore partitions. Checks identity, GPT extents, SHA-256, and reads back after writing.
  CLI: `restore-partitions /path/backup-set.json --partition var --port <port> --yes`
  Restoring only `var` undoes the mode/Wi-Fi changes.
- **JiboRestore** ([`restore_emmc.py`](https://github.com/Jibo-Revival-Group/JiboRestore)): whole-eMMC raw write from sector 0. Linux only, destructive, same-robot dump only. Last resort.
- eMMC health / low-level: `Shofel/EMMC_RECOVERY_GUIDE.md` in JiboRestore (ERASE is destructive).

## Symptoms
| Symptom | Try |
|---|---|
| Mac doesn't see `0955:7740` | Data cable, direct port (no dock), approve "Allow accessory", re-enter RCM (power fully off first). Still no: try other ports, then a Linux PC. |
| Backup stops with USB-link timeout | Power off → RCM → DFU → retry (auto-slower reads). |
| Boots but no green check / no IP | Wrong Wi-Fi password or WPA3-only network → rewrite Wi-Fi over USB; try a 2.4 GHz WPA2 SSID. |
| Connects then drops Wi-Fi | Some software versions drop Wi-Fi when the old servers don't answer → rerun Set Wi-Fi with the toolkit. |
| `ssh` refused | Not in int-developer mode (`jibo-getmode`), or the IP changed — use the DHCP reservation. |
| ROM 403 | Session/ACO expired — reconnect (rom-control does this). |
| `arecord: Device or resource busy` | audio-service owns `hw:ADC`; let him stream to your server instead (page 3). |
| Can't edit files on robot | `jibo-mount --rw` first; `/usr/local` is also ro. |
| Brain can't reach Jibo | The brain never calls Jibo. Check the tunnel: `systemctl status jibo-tunnel`. After restarting the brain, restart the tunnel too. Ping won't answer once the firewall is on. |

## Things that cost us an evening
| What you see | Why |
|---|---|
| He talks but never moves | His motors ignore everything until they've found their home position once. Call `jibo.expression.indexRobot()` at start. |
| A whole sentence goes missing | One stray or unclosed speech tag and his voice engine drops the line. `wellFormed()` in `brain/esml.js` repairs them. |
| He listens for 20 seconds after you stop | He boosts his microphones until a quiet room looks loud. Measure the room's noise first (`brain/hub.js`). |
| A dance stops by itself | The "somebody picked me up" reflex noticed his own dance. |
| Beeping when you pat his head | His original touch routine is still running under yours. |

## Logs
- Robot: `/var/log` (tmpfs, cleared on reboot); revival log panel on :15150 if installed.
- Box: `journalctl -u jibo-brain -f`.

## Getting help
Jibo Revival Group Discord (linked from jibo.guide).
