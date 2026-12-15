# Hardening (bring-up day)

Run these once Jibo is in int-developer mode on its isolated Wi-Fi, and **after** the toolkit and raw eMMC backups ([wiki/02](../wiki/02-modding-and-backup.md)). Everything is driven from the box:

```bash
./bringup.sh <jibo-ip>                    # add --wipe-asr-logs to delete old speech recordings left on Jibo
```

| Step | What it does | If it goes wrong |
|---|---|---|
| 1. Pin host key | Saves Jibo's SSH host key for you and for the tunnel service. Refuses to run if the key has changed. | — |
| 2. Snapshot | `tar` of `/var/jibo /var/etc /usr/local/etc /etc/ssh /etc/init.d` saved to `/srv/jibo/backups` (SHA-256 alongside). This is the only time you type the password `jibo`. | Restore this tarball. |
| 3. Keys | Writes root's `authorized_keys` with your admin key (full access) and the tunnel key (port-forward only; options chosen for Jibo's OpenSSH version). Any old keys are listed, then removed. | Password login is still on at this point. |
| 4. Harden | `robot/harden-robot.sh`: sshd key-only (validated with `sshd -t`, reloaded without dropping sessions); ASR `log_audio`, `log_text` and `post_to_performance_service` set to false and the log upload URL pointed nowhere; Google DNS priming turned off; firewall installed but **not yet enabled at boot**. Originals are kept as `*.orig`. | An invalid sshd config is rolled back automatically. |
| 5. Firewall | `S22jibo-firewall try` locks it down, then a **new** connection runs `confirm`, which also enables it at boot. Inbound: SSH from the box only. Outbound: replies and DHCP only. IPv6: loopback only. | If `confirm` never arrives, it reopens itself after 2 minutes. |
| 6. Reboot check | Optional reboot, then checks that the firewall, ASR setting and keys all survived. | — |

After the run, scan from **another** device on Jibo's network (`nmap -Pn -p- <jibo-ip>`); every port should show as filtered. Then `sudo systemctl enable --now jibo-tunnel`.

Firewall by hand on the robot: `sh /etc/init.d/S22jibo-firewall {status|stop|start}`. `stop` opens everything until the next boot.

**Test without a robot:** `./test.sh` runs the robot-side scripts against a fake filesystem built from real Jibo files. Run `../tools/fetch.sh` first to download them.

**Checked on our robot:** the firewall, the keys and the speech settings work, and a scan from another machine found nothing open. Yours may run a different software version, so keep the backup close.
