# jibo-agent (on-robot skill)

Jibo's half of the assistant: one file, `jibo-agent.js`, started at boot as its own skill. It runs in Jibo's Electron skill runtime and uses only the Jibo SDK and modules already on the robot (`ws`, `http`). It adds no models and no new dependencies. Protocol: [brain/PROTOCOL.md](../../brain/PROTOCOL.md). Tests: `brain/test/agent.test.js` (mock SDK, run with `npm test` in `brain/`).

## What runs on Jibo
| Feature | How |
|---|---|
| Wake word | Stock "Hey Jibo" (`jibo.jetstream.events.hjHeard`). |
| Speech to text | Jibo's own listening service streams one utterance per wake word to the brain, which transcribes it with Whisper. The few seconds after each answer are listened to as well. |
| Speaking | `jibo.embodied.speech.speak(esml)`, queued in order. Animations and dances are played as ESML `<anim cat/filter/name>` tags through the same queue. |
| Touch | A quick **tap** (under 0.7 s, one pad) interrupts and sends `cancel` to the brain. A **stroke** (several pads, or longer) gets an affection reaction when he's idle and never interrupts him. **Holding** his head for 3 s turns privacy mode on or off. "Hey Jibo" also interrupts. |
| Local commands (no language model) | stop / never mind · louder / quieter · what time is it · "privacy mode" / "stop listening" · "learn my face". The words themselves are recognized by Whisper on the box. |
| Privacy mode | Jibo switches to "wake word only": the wake word is matched on the robot and no speech is captured or streamed. The brain also refuses audio unless the robot reports privacy off, and cuts a turn in progress. Nothing else is sent except `privacy:true`; photos are refused; the ring is dim red and his eye closes. **Only holding his head ends it** (voice can't: nothing is listening). It survives a skill restart. If the switch fails he says so. The camera still runs inside the robot for face tracking; no picture leaves it. |
| Screen | Lower-third PIXI cards (answer, list, status, timer) so the eye stays visible. Tap to dismiss; they auto-hide after 25 s. |
| Confirmations | `confirm.request` from the brain: Jibo speaks the question after his current sentence, shows it on screen and lights the ring blue, then waits 10 s. A head touch = yes; a spoken "yes/sure/do it" = yes; anything else or silence = no. The brain decides whether the answer counts. |
| Timers | Kept on the robot, so they still go off if the link drops. The card counts down live and comes back for the last minute; "how much time is left?" is answered on board. When one ends Jibo speaks and the brain gets a `timer_done` event. |
| Camera | `jibo.media.takePhoto`, only when the brain requests it. The LED ring turns white while the photo is taken. |
| Events sent to the brain | head_touch, screen_tap, person_arrived, loud_noise, plugged_in/unplugged, privacy_on/off, timer_done, picked_up/put_down. Context (battery, light, active speaker id) is sent every 30 s. |
| Reminders | Kept on the box. Jibo says when he's free to speak, and refuses while he's busy or private, so nothing is lost. |
| Link | Reconnects with backoff up to 30 s. If the brain is unreachable, Jibo says so and the local commands keep working. |

## Install (over SSH as root)
The stock `be` skill on this robot has no `postinit.js`, and in developer mode `be` doesn't run anyway. So `jibo-agent` is its own skill, started at boot by the skill manager. Two settings files change: one to start it, one to send his listening to your box.

```bash
# on the robot
S=/opt/jibo/Jibo/Skills/jibo-agent
mkdir -p $S        # copy package.json, index.html, jibo-agent.js here
ln -sfn /opt/jibo/Jibo/Skills/@be/be/node_modules $S/node_modules   # jibo SDK + ws from the stock skill
C=/usr/local/etc/jibo-ssm/jibo-ssm-int-developer.json
jibo-mount --rw; cp -p $C $C.orig
# add  "startSkill": "jibo-agent",  under "SkillsService"
# then point his listening at the tunnel: wiki/03, "How speech reaches the box" (keep a .orig of that file too)
jibo-mount --ro; reboot
```
Listening: "Hey Jibo" starts jetstream's own turn, which streams to the brain's `/v1/listen` (Whisper); the skill takes the text from `jetstream.events.globalTurnResult`. Follow-ups use `jetstream.startLocalTurn`.

Turning: between conversations his attention mode is `ATTRACTABLE` (he looks toward snaps, voices, movement and faces); while he talks it is `SPEAKING`. Jibo's own software turns him on "Hey Jibo"; `turnToVoice` does it for follow-ups.

**Face enrollment:** "Hey Jibo, learn my face" (only for a voice he knows with high confidence). Same calls as the stock introductions skill; he counts five good photos, stored on the robot under the speaker's voice ID. He needs the face tracker to hold the face, so misses are normal (first real run: 5 of 26). Then map the ID on the box with `people.js add`.

**Animations:** `brain/expressions.js` lists what he can do (pictures for everyday words, gestures, 90-odd performances). Pictures are placed by code, not the model: his own word list misses plurals, and any other animation at that moment hides it. Performances are inline `<show name='…'/>` tags because the model writes tool calls as text once it has started talking. After editing, check names with `ANIMDB=<animdb.json from the robot> npm test`.

**Owner check:** `verified` = a high-confidence voice AND a visible face whose latest *face* hypothesis is the same ID (score >= 0.5, 0.2 ahead of the next). Never use `getPresentPersons()` for this: its IDs are fused, so a voice alone can label any visible face. Not tested against a photo of the owner, so keep confirmations on risky actions.

**Motors:** they ignore every movement until `jibo.expression.indexRobot()` has run once after power-up (the stock `be` skill did it; ours does it at start, so he turns by himself for a few seconds). Check with the body service's `/axis_state` (port 8282): `index_count` must be above 0 on pelvis, torso and neck.

**Dropped lines:** his tag parser rejects a whole line over one stray or unclosed tag. `wellFormed()` in `brain/esml.js` repairs them; the skill falls back to plain words.

**Pictures:** the brain marks one per sentence (`<anim cat='emoji' …>`); the skill takes the tag out and plays the clip itself, held until he finishes talking (3 to 15 s). Inside speech a clip lasts under 2 s. Three things blanked or bent them, all seen in screenshots of his screen (`Page.captureScreenshot` over the debugger): his speech engine adds its own picture for the same word (its hot words are off while one is up); a clip stopped halfway leaves his eye hidden (the screen is reset first); and this robot's overlay layer has a wrong home pose, 386 px low and half height (`fixOverlay()` measures it at start and takes it out). All 158 clips the skill can pick were checked by screenshot. A held clip is frozen at one frame, so `liven()` keeps it moving: drawn clips run the last part of their build back and forward every 2.7 s (the turtle ducks in and comes out), stills sway, and clips with no hold point (coffee) are played again.

**Quick reactions:** a plain "do a silly dance" skips the model (`danceFor()` in `brain/expressions.js`). Petting uses the stock animations and rules: touching pads 0-2 or 3-5 plays `HeadTouch_Left_02` or `HeadTouch_Right_02` (a deep lean, at 1.5x speed, with `ei_purring_03/04/06` at random over it), starting 0.1 s after the touch. Jibo's own head-touch action (two beeps, then a switch to idle) is unhooked while the skill runs, then `_01` (a head wiggle) if the hand stays; pad 5 alone a `Tickle_Head_0x`. Lift lines are in `LIFT_LINES`. Each lift logs its last 2 s of gyro/acc readings in `agent._log()`, for tuning.

**Debugging:** skill files must be world-readable (0644), because the skill runs as `jibo-skill`. `agent._state()` and `agent._log()` are readable through DevTools port 9222 over an SSH forward. Restart without a reboot: POST `/stop`, then `/run` with `{"dirName":"jibo-agent"}`, to `127.0.0.1:8686` on the robot.

**Undo:** `jibo-mount --rw; cp -p $C.orig $C; jibo-mount --ro; rm -r $S; reboot`.

## Not proven on the robot yet
1. The `LOOK` coordinates in `jibo-agent.js` (guessed in metres in Jibo's frame) point the right way.
2. Photos, end to end.
3. Privacy mode with the box switched off.
4. Who he thinks he sees, when shown a photo of the owner. Keep confirmations on anything risky.

**Picked up:** his `/imu` stream has a `moving` flag, but it comes on 3 s late and also for his own movements. "Picked up" is a tilt past 15 degrees (a dance reaches 9), or raw shaking (gyro > 0.3 rad/s or acc off by > 0.4 m/s2; talking reaches 0.21 and 0.17) in 4 of 6 readings while the motors are still and nobody has touched his head for 1.5 s.
