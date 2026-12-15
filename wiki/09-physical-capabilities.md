# 9 · Physical capabilities: body, expression and senses

Everything Jibo can **do** and **sense**, from the stock configs, SDK typings and the original App Toolkit, as kept by the community in [JiboOs](https://github.com/Jibo-Revival-Group/JiboOs) and [OriginalSDK](https://github.com/Jibo-Revival-Group/OriginalSDK). Short paths: `ETC` = `JiboOs/V3.1/build/usr/local/etc`, `BE` = `JiboOs/V3.1/build/opt/jibo/Jibo/Skills/@be/be`, `ADA` = `BE/node_modules/jibo-anim-db-animations`, `TK` = `OriginalSDK/JiboAppToolkit.pdf`. "(?)" = uncertain; confirm on the robot.

The skill SDK (`jibo.*`, typings in `BE/node_modules/jibo-service-clients/lib/dts`, `jibo-common-types/lib/docs`, `jibo-expression-client/lib/dts`) is what our `jibo-agent` skill uses. It exposes **far more than ROM** (the remote protocol): ROM has no LED, IMU, battery, presence or face-ID access.

---

## Part A — Doing

### A1. Body and motion
| Item | Value | Source |
|---|---|---|
| Degrees of freedom | 3 rotary: **pelvis** `bottomSection_r`, **torso** `middleSection_r`, **neck/head** `topSection_r` | `jibo_body.kin`, `JiboBodyAxis` enum |
| Geometry | Axes are slanted, so combined rotations swivel **and tilt** the head; that's how Jibo leans, nods and looks up/down | kinematic files |
| Range per axis | ±3.0543 rad (±175°), flagged `isCyclic: true`; dances tagged `360` suggest full spins (?) | `jibo.lim`, animdb |
| Speed / acceleration limits | 10 / 30 per axis (probably rad/s, rad/s²) (?) | `ETC/jibo-body-service.json`, `jibo.lim` |
| Command rate | 4–40 Hz (?) | body service `minCommandRate`/`maxCommandRate` |
| Mass | ≈3.5 kg (base 1.54, pelvis 0.49, torso 0.41, head 1.11) (?) | `ETC/jibo-kinematic-model.json` |
| Motor buses | pelvis + torso `/dev/ttyTHS1`, neck `/dev/ttyTHS0` | body service |

**Safety built in:** a torque/time motion limiter, stall/encoder/thermistor/power faults per axis, lockouts when **not upright**, **falling** or **no battery**, CPU temperature limits (85/90 °C), and fan control.

**How a skill moves him (SDK):**
- `jibo.expression`: `createAndPlayAnimation`, `acquireTarget({position})`, `awaitFace({timeout, maxAngle})`, `centerRobot`, `blink`, attention-mode stack `pushAttentionMode`.
- `jibo.animate`: `createLookatBuilder()` (`startLookat(xyz)`, continuous mode, orient fully), `createAnimationBuilder(uri)`, `createAccelerationTransitionBuilder(vel, acc)`.
- Animations are `.keys` keyframe files at 30 fps; layers can target only body, only eye, LED, screen, etc.
- Low level (avoid unless needed): body service WebSocket `:8282/axis_command` with modes LIMP, BRAKE, VELOCITY, TRAJECTORY, POS_VEL...

**Attention modes** (who/what he pays attention to): OFF, IDLE, RELAXED, NAP, DISENGAGE, ENGAGED, SPEAKING, FIXATED, ATTRACTABLE, MENU, COMMAND. The native service picks targets (faces, voices, motion); we choose the mode and can push/pop modes.

**ROM equivalent:** `LookAt` with `Position [x fwd, y left, z up] m`, `Angle [theta, psi] rad` (relative), `ScreenCoords`; `TrackFlag`, `LevelHeadFlag` (keeps the screen level); events `onLookAtAchieved`, `onTrackEntityLost`. `Entity` targets are marked unsupported.

### A2. Animations, dances and expressions
**1,761 animations in 112 categories** (`ADA/animdb.json`), 589 with their own sound. Largest categories:

| Category | Count | Category | Count |
|---|---|---|---|
| emoji | 382 | thinking | 30 |
| jiboji (animated scenes: bubbles, fireplace…) | 148 | affection | 29 |
| ib | 137 | emotional-intent (purring, yawn…) | 29 |
| **dance** | **98** | audio-music | 27 |
| yoga (e.g. `downward_dog_inhale`) | 69 | sleep | 21 |
| happy | 38 | system-states (low battery, shutdown, turn on, hatch) | 21 |
| poses (lean, look up…) | 35 | surprised, disgusted, sad, laughing, greeting | 10–21 each |
| confused | 31 | listening, headtouch, glances, blinks, idle | 6–16 each |

**98 dances**, including: Carlton, disco ball, robotic, waltz, foxtrot, tango, swing, samba, flamenco, belly dancing, the twist, the Charleston, cabbage patch, dab, two-step, headbanger, techno/house/funk/pop/smooth jazz/country "music dances" (with built-in tracks), rocking chair, sway. Query by filter terms `music`, `loop`, `rom-upbeat`, `rom-silly`, `rom-ballroom`, `rom-electronic`, `rom-slowdance`, `body-only`, `360`.
- 30 built-in music tracks (`ADA/audio/music`).
- **No beat tracking.** "Music dances" carry their own audio. Dancing to *your* music would need BPM detection (box or audio-service energy) + picking/looping body-only dances at matching tempo (our feature to build).

**Triggering:** ESML in speech: `<anim cat='happy'/>`, `<anim name='Carlton_01'/>`, `cat='dance' filter='music, rom-upbeat'`, `nonBlocking`, `loop`, `layers`; emoji `cat='emoji' filter='&(pizza)'`. Cheat sheet: `esml-reference.js` in [Jibo-llm](https://github.com/Jibo-Revival-Group/Jibo-llm).

### A3. Eye, face and screen
- Screen 1280×720 touchscreen, backlight adjustable (`system.setBacklight`).
- The eye is a deformable mesh (9 control points), with position, scale, rotation, RGBA colour, texture swaps (eye shapes, glow, radar, 43 emoji images), glow/halo and lighting filters, plus an **overlay** layer and background colour/texture.
- Eye behaviours: blink, double blink, laugh, dilation, bounce, quiver, close/open.
- Built-in GUI views: Eye, Text, Image, Menu, Contacts, Pause overlay; components Button, List, Label…; plus a **live camera viewfinder** (`jibo.media.setViewfinder`).
- Our skill can also draw anything else in HTML or PIXI.

### A4. LED light ring
- RGB ring, colours 0–1 per channel. Control: `jibo.expression.setLEDColor([r,g,b])` / `jibo.animate.setLEDColor`, LED keyframe layers (142 animations use it), body service `/led_command`. **Not available over ROM.**
- Stock meanings: blue while listening, magenta in remote mode, red on Wi-Fi loss/errors.
- Ideal as an at-a-glance state light (listening, thinking, privacy, camera in use).

### A5. Sound
- One speaker (mono DAC, `hw:TLV320DAC3100`) (?). Master volume 0–1.
- **Voice:** one voice, `griffin`, 48 kHz, on-board. Expressive controls: pitch, pitch bandwidth, duration stretch; emotion effects (excited, worried, disapprove, affectionate, sorrow, laughter, emphasis…); audio post-effects (pitch shift, autotune, vocoder, chorus, flanger…); 29 canned vocal clips ("wow", "oops", "huh", "woo hoo", laughs…); ESML `<style set='enthusiastic|sheepish|confused|confident'>`, `<pitch>`, `<duration>`, `<break>`, `<say-as>`.
- **Sound library:** 279 sfx, 172 short vocal "SSA" clips, 49 device sounds, 40 emotional-intent, 30 music, 17 remote-mode.
- **Arbitrary audio:** from a skill `jibo.sound.add/play(alias, {volume})`; via ROM `FetchAsset` + `<audio path='name'/>` in ESML.

---

## Part B — Sensing

### B1. Vision
| Item | Value |
|---|---|
| Cameras | 2 × 1280×720 in the head ("eyes"), ~30 fps max (?), 8.2 cm apart (`left_eye`/`right_eye` at ±0.041 m) |
| Which is which | Camera 0 = right eye, likely the **wide/fisheye** one used for all perception; camera 1 = left. Numbering conflicts between sources (?) |
| Per-robot calibration | `/var/jibo/lps/CameraModelParams{L,R}.json`, `InterCameraTransform.json` — **irreplaceable: back them up** |
| Field of view | Only at runtime: `jibo.lps.motionData.cameras[i].fov` |

**Photos:** `jibo.media.takePhoto(camera, type)` — preview 640×360, full 1280×720 (default), **4 MP 2688×1520**; JPEG q92; stored in `/opt/jibo/Photos` (our design: don't store). ROM: `TakePhoto` lowRes/medRes/microRes (highRes unsupported), `Distortion` flag (corrected vs fisheye). **Video:** ROM `Video` → MJPEG stream (?resolution). Live preview on the screen via viewfinder.

**Perception running on board (LPS, CUDA):**
- **Face detection** (min 40 px, up to 3 tracked faces), **person** re-detection, **motion** blobs (3 tracks), **QR code** reading (`jibo.lps.readBarcode`).
- **Tracking**: each entity has `id`, `position {x fwd, y left, z up}` (metres, estimated), `velocity`, `orientation`, `in_fov`, `occluded`, `confidence`, and identity (`name`, `kind: face|voice|fused`).
- **Visual awareness map**: 8 sectors around him, each with `activity`, `audioLevel`, `lightingLevel`, `lightingQuality`, `visibility`.
- **Who's speaking**: fuses voice direction + faces (`speaking_threshold`, `getActiveSpeaker`).
- **Face recognition** (identity service): up to **16 people × 5 examples**, on board; enrol with `jibo.ics.createIdentity / sendTrainingRequest`.
- Events: `presenceStarted/Ended` (someone arrived/left), `visibleFaceStarted/Stopped`, `idAcquired/idLost` (recognised/lost a known person).
- **Not available:** gaze direction, emotion, age, gestures, general object recognition. Face pose and 68-point landmarks exist but are off by default. Object/scene understanding → photo to the box's vision model.
- **Light**: no light sensor; brightness and lighting quality estimated from the camera (`jibo.lps.lightingLevel`, per sector).

### B2. Hearing
- **6 microphones** (per-mic calibration in `/var/jibo/audio/audio_calibration.json`), beamforming with a **beam locked onto the wake-word speaker**, echo cancellation (hears you while he talks), sound-source localisation.
- **Wake word** (Sensory), **speaker ID** (text-dependent, i.e. on the "Hey Jibo" phrase), end-of-speech detection. No offline dictation (page 5).
- Signals a skill gets:
  - `jibo.system.inputEnergy` at 20 Hz: overall, ~1 kHz, ~500 Hz, ~200 Hz levels (dB).
  - **Loud noise / audio spike** detector with baseline statistics; "loud environment" signal.
  - Audio entities: `ENERGY`, `HOT_WORD`, `SPEAKER_ID` with direction and confidence → turn toward sounds.
  - ROM: `onHotWordHeard` with speaker direction (`LPSPosition`).
- Audio service routes (`:8383`): `/loc_track`, `/beam/*`, `/levels`, `/input_energy`, `/detection`, `/events`.

### B3. Touch
- **6 head pads** (front/middle/back × left/right): `touchOn/touchOff/touchChanged` with per-pad state → strokes, taps, holds, which side.
- **Screen**: tap (with coordinates), swipe up/down/left/right; gesture and touch managers in the skill SDK.
- **Hatch** open/close sensor (back of head). No other physical buttons are exposed.

### B4. Body and environment sensors
- **IMU** (accelerometer + gyro, `/dev/spidev1.0`): `up`, `moving`, acceleration, rotation rate → detect **picked up, tilted, falling**; motors lock out when not upright.
- **Battery**: yes. Source (battery/mains), level, charge rate, cycles, temperature; `pluggedIn` / `unplugged` events; low-battery thresholds.
- **Temperatures**: main board, CPU, intake/exhaust air, each motor.
- **Wi-Fi**: SSID, signal strength, speed, IP.
- No proximity sensor, no light sensor.

---

## Unknowns to check on the robot
- [ ] RAM, real FOV of each camera, which camera is wide
- [ ] Whether the body can spin continuously (cyclic axes) or stops at ±175°
- [ ] Video stream resolution and frame rate
- [ ] Wake-word sensitivity setting (none found in config)
- [ ] How much CPU is left while face tracking + listening (keep Jibo responsive)
- [ ] Battery health (`cycles`, `max_capacity`) — it's an old battery
