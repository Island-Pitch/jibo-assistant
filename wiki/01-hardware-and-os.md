# 1 · Hardware & OS

Sources: the community's [Troposphere](https://github.com/Jibo-Revival-Group/Troposphere), [JiboOs](https://github.com/Jibo-Revival-Group/JiboOs) (discontinued) and [JiboDocs](https://github.com/Jibo-Revival-Group/JiboDocs), plus our own robot. "(?)" = not confirmed anywhere. Software versions differ, so check yours.

## Hardware
- SoC: NVIDIA **Tegra K1 (T124)** — 4× Cortex-A15 + Kepler GPU, **armhf** (32-bit ARM). RAM (?).
- Storage: eMMC ≈ 15.77 GB. Recovery via Tegra RCM (USB `0955:7740`).
- Screen: **1280×720** touchscreen (Xorg nvidia driver, rotated; tslib touch). Backlight `/sys/class/backlight/backlight.9/brightness`.
- Cameras: 2 × 1280×720, `/dev/video0`, `/dev/video1` (CUDA pipeline in the LPS service). ROM `ScreenCoords` use 640×480 camera space.
- Audio: mic array capture `hw:ADC`; speaker `hw:TLV320DAC3100`.
- Body: pelvis/torso motors on `/dev/ttyTHS1`, neck on `/dev/ttyTHS0`; 6 head-touch pads; LED ring; fan `/sys/class/hwmon/hwmon5/pwm1`.

## OS
- **Buildroot** Linux ("Welcome to Buildroot on Jibo-AD"). Init = BusyBox `inittab` → `/etc/init.d/rcS` → `S##` scripts. **No systemd.**
- Key init scripts: `S09wifi-enable`, `S12dns-prime` (forces DNS 8.8.8.8 → `/run/resolv.conf`), `S21firewall`, `S36sshd`, `S39audio-enable`, `S45network`, `S48avahi-daemon`, `S57alsa-volume`, `S60alsaloopback`, `S63body-board-power`, `S66ntp`, `S69start-X11`, `S72jibo-apply-update`, `S75jibo-service-registry`, `S78jibo-system-manager`.
- Firewall (`S21firewall`): normal mode opens only 22, 8779, 15150. **int-developer skips the firewall**, which is why 8088/8089/8160 become reachable.

### Partitions (`/etc/fstab`)
| Mount | Device | Mode | Notes |
|---|---|---|---|
| `/` | rootfs | **ro** after boot | `jibo-mount --rw` to edit |
| `/usr/local` | mmcblk0p4 | ro | services, configs (`/usr/local/etc/*.json`), voices |
| `/var` | mmcblk0p5 (500 MiB) | rw | `mode.json`, Wi-Fi, credentials |
| `/opt` | mmcblk0p6 | rw | skills (`/opt/jibo/Jibo/Skills`), photos |
| `/tmp`, `/var/log` | tmpfs | rw | lost on reboot |

### Important files
| Path | What |
|---|---|
| `/var/jibo/mode.json` | `{"mode":"int-developer"}` — read with `/usr/bin/jibo-getmode` |
| `/var/etc/wpa_supplicant.conf` | Wi-Fi (interface `wlan0`, udhcpc) |
| `/var/etc/network/interfaces` | `post-up` hooks |
| `/var/jibo/credentials.json` | cloud credentials / endpoint |
| `/usr/local/etc/jibo-jetstream-service.json` | hub hostnames — `HubClient.override` redirects his listening to your server |
| `/usr/local/etc/jibo-system-manager.json` | which services start |
| `/usr/local/bin/jibo-ssm/lib/skills-service-manager.js` | the skill manager. Some versions drop Wi-Fi here when the old servers can't be reached (`testJiboServer`); ours had no such check |
| `/usr/local/share/ttsservice/voices/en_us/griffin/` | Jibo's voice |
| `/usr/local/share/asr/hey_jibo` | wake-word model (Sensory) |

## Services (jibo-system-manager, :8585)
| Service | Port | Role |
|---|---|---|
| body | 8282 | motors, head touch, LEDs, backlight, fan (REST API undocumented) |
| audio | 8383 | mic array, beamforming, sound localization (`/levels`, `/beam/*`, `/loc_track`, `/mixer`...) |
| tts | **8089** | on-robot speech (griffin voice, 48 kHz → ALSA `TTSOut`) |
| asr | **8088** | wake word ("Hey Jibo", local Sensory + speaker ID) and ASR |
| jetstream | 8090 | listen/turn orchestration, cloud hub client (`/listen/start_local_turn`, `/proactive/trigger`...) |
| nlu | 8787 | language understanding |
| lps | 8484/8486 | perception, cameras, face tracking |
| media 7979 · identity 8489 · server 8888 · registry 8181 · monitor 4111 | | |

Skills layer (jibo-ssm): SkillsService 8779, RemoteService (backs **ROM :8160**), WifiService 8668, Notifications 8001; developer modes add DevShell 8686, sync 8989, debug 9191.

## Face / screen rendering
- The face is an **Electron** app (`/usr/bin/electron/electron --remote-debugging-port=9222 /usr/local/bin/jibo-ssm/skill-main.js`, user `jibo-skill`, `DISPLAY=:0`). Old Electron/Node (likely Electron 2-era; ES6 classes and arrows yes, async/await unverified).
- Eye rendered with PIXI.js 4.6 + three.js (`@be/be/node_modules/jibo/lib/docs/rendering/eye/`). Animations: `jibo-anim-db-animations/animations/**.anim`.
- Ways to put UI on screen, easiest first:
  1. ROM `Display` → Eye / Text / **Image(URL)** — handy for debugging.
  2. A custom skill (HTML page in the Electron runtime) — full control, and **what this project does** ([jibo-cli](https://github.com/Jibo-Revival-Group/jibo-cli) has templates).
  3. X11 apps on `DISPLAY=:0` (Troposphere runs SDL/Chromium this way) — would fight the Electron face.
  4. Chrome DevTools on :9222 — debugging only.

## Audio internals
- `S60alsaloopback` loads `snd-aloop` and runs `jibo-audio-pump-device` creating named PCMs: playback `TTSOut`, `MediaOut`, `SDKOut`; capture `ASRIn`, `MediaIn`.
- Raw microphone capture fights the audio service for the device ("Device or resource busy"). We don't do it: his own listening service can stream each utterance to your server instead.
- Arbitrary audio playback: probably `aplay -D SDKOut` or `MediaOut` (?).

## Custom firmware (Troposphere)
Early WIP. Adds a **Debian 13 armhf chroot** (`/opt/test/dual_rootfs`) so apt/Python/Node are available on the robot, a `/etc/hosts` cloud redirect, faster init, an SDL boot splash. Stock services and the Electron face are unchanged. Not needed for this project; worth watching if we ever want to run code *on* Jibo.
