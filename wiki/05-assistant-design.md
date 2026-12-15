# 5 · Assistant design

Principles:
1. **Build the whole system, then bring Jibo online.** We wrote and tested both halves against a pretend Jibo before touching the real one.
2. **Jibo does everything he can on board.** The box does only what he physically can't.
3. **Private by default. The home network is not trusted.** See [SECURITY.md](../SECURITY.md).

## What Jibo does himself

| Capability | On-board engine | Source | Status |
|---|---|---|---|
| Wake word "Hey Jibo" | Sensory, `/usr/local/share/asr/hey_jibo` | `jibo-asr-service.json` resident task | ✅ works without the cloud |
| Who is speaking | Sensory speaker ID (`sensory_spkr_id_td`), enrollment in `/var/jibo/asr/sensory_data_td/` | asr config | ✅ works; enroll your own voices |
| End of speech | `jibo_energy_eos` | asr config | ✅ local |
| Mic beamforming, echo reference, sound direction | audio service :8383 (`/beam/*`, `/loc_track`, `/ref`) | audio config | ✅ local |
| **Full speech-to-text (dictation)** | ❌ Not on board: the only dictation recognizers are cloud (`google_asr`, Nuance); the old ASR service is disabled and jetstream streams utterances to the (dead) Hub | jetstream config | **Box: Whisper** via `brain/hub.js` |
| Speech output in Jibo's voice | griffin TTS, `/usr/local/share/ttsservice/voices/` | tts config | ✅ local |
| Expressions, dances, eye animation | animation DB + ESML | skill runtime | ✅ local |
| Face detection + tracking, look at people | LPS (CUDA on the K1) | lps config | ✅ local |
| **Who is in the room (face recognition)** | identity service :8489, `deepid`, up to 16 people × 5 examples, `/var/jibo/identity/faces` | identity config | ✅ works; enroll with "Hey Jibo, learn my face" |
| Head touch, screen touch/swipe | body service, skill runtime | | ✅ local |
| Screen UI | Electron skill runtime at 1280×720; stock skills draw with PIXI (`jibo.face.views` / `jibo.face.stage`) | | ✅ local |
| LLM / reasoning | ❌ Tegra K1, 32-bit ARM, old userland. Not realistic. | | Box |
| Understanding photos | ❌ | | Box (vision model) |

**No AI models were added to Jibo.** His processor and memory stay free for his own services, so he stays responsive however busy the box is. Small speech models would probably run on him, but slowly and at the expense of everything that makes him feel alive.

**What leaves him:** one utterance after "Hey Jibo", and a few seconds of listening after each answer. Never continuous audio.

## Working together asynchronously
Jibo and the box are two independent agents, not a terminal and a server. **Jibo never blocks on the box.**

| Jibo handles alone, instantly | The box handles, at its own pace |
|---|---|
| Wake word, turning toward you, "mm-hm?" | Thinking: LLM answers, planning, tool use |
| Listening, end-of-speech, speaker/face ID | Photo understanding |
| "Thinking" animation + screen state the moment you stop talking | Memory lookups and updates |
| Simple commands by rule: stop, volume, privacy mode, time, running timers | Skills you add |
| Head/screen touch, interrupting itself | Proactive messages: reminders, greetings |
| Idle life: looking around, noticing people arrive | |

Rules that make this work:
- Every message is fire-and-forget with an id; replies stream back whenever ready. Jibo keeps animating, tracking and listening meanwhile.
- If the box is slow, Jibo fills the gap locally (glance, "let me think…", progress on screen), and never sits frozen.
- New input (a wake word, a head touch) cancels the turn in progress on both sides by id.
- The box can start conversations: it sends `say`/`screen`, and Jibo decides *when* to deliver them (not mid-sentence with someone else, not in privacy mode).
- If the link drops, Jibo keeps doing everything in the left column and says so if asked for more. Queued box messages are delivered on reconnect if still relevant.

## Why a skill on the robot, not remote control
The other way is to drive him over the network through his remote-control, speech and voice ports. That leaves several **unencrypted ports with no password** open on your network, and makes the box do the robot's job. With a skill on the robot:
- Everything he can do happens locally, at once.
- There is exactly **one** way in: an encrypted tunnel that the box opens. The other ports are closed to the network.
- If the box is down he says so, and still does timers, volume, the time and all his reactions.

The community's [AI bridge](https://github.com/Jibo-Revival-Group/JiboOs) proved that a skill can go from wake word to a computer and back to his voice. Ours is written from scratch, for old Electron: no async/await, no optional chaining, no object spread.

The exact messages are in [brain/PROTOCOL.md](../brain/PROTOCOL.md).

## People and access
Recognition is Jibo's (face ID + speaker ID, on the robot). Access is the box's, enforced **in code**: the model is only offered the tools and memories the speaker's level allows, and `runTool` checks again. Nothing depends on the prompt keeping a secret.

| Level | Who | Gets |
|---|---|---|
| guest | anyone not recognized, or not confidently | chat, time, timers, volume, dances, screen; any tool you open to guests |
| known | friends you enrolled; also **you when only your voice matches** | the above, plus remember/recall **their own** facts |
| owner | you, with voice high-confidence **and** your face in view (`verified`) | everything, including household facts and the camera |
| confirm | (a tool setting, not a person) | owner, **plus** a head touch or spoken yes on Jibo before it runs |

- **Per tool**, changeable: `node people.js allow <tool> <guest|known|owner>`. New tools default to owner-only (`DEFAULT_LEVELS` in `brain/tools.js`). Future home-automation skills plug in the same way, e.g. lights → guest, door lock → owner.
- **Conversation history is cleared whenever the speaker changes**, so a friend can't ask about what you just said.
- **Household facts** (no person attached) can only be saved and seen by the owner. Removing a person deletes their facts.
- **Greetings (built):** when an enrolled person (known or owner) comes into view after being away for 2 h or more, the box writes a one-sentence greeting, Jibo says it, then listens for a reply. The reply continues that conversation.
  - **Who:** strangers are never greeted.
  - **What it may mention:** only that person's own memories (a face alone never unlocks household facts), and nothing personal if anyone else is in view.
  - **When it's skipped:** during a conversation, in privacy mode, or in quiet hours. Tune in `.env`: `GREETINGS`, `GREET_AFTER_MIN` (120), `GREET_QUIET_HOURS` (`22-7`).
- **Private proactive messages:** `POST /say {"text": ..., "private": true}` returns 409 unless Jibo sees only owners. The caller retries later.
- **Confirm level** for risky skills: `node people.js allow <tool> confirm`. Only the owner is offered the tool. Before it runs, Jibo asks out loud (the wording comes from the skill's code, e.g. "Unlock the front door?") and waits 10 s. It runs only on a head touch while Jibo sees an owner, or a spoken "yes" from the verified owner. "No", silence, a friend's yes, privacy mode or Hey Jibo all cancel it.
- **Adding a skill** (home automation etc.): `addTool(definition, handler, { level, confirmPrompt })` in `brain/tools.js`. New skills default to owner-only.
- **Caveat:** a photo or a voice recording might fool recognition. Don't open anything that matters to voice alone.


**Adding a person**
1. Their voice has to be enrolled on Jibo already. Then, from that voice: "Hey Jibo, learn my face".
2. The brain's log shows `unenrolled person id <id>`.
3. On the box: `node people.js add <id> Sam known`. To remove them and everything remembered about them: `node people.js remove <id>`.

## Speed
Aim for the first spoken word within about two seconds of the last one you said, and fill the gap on the robot. Two things helped most: the prompt is arranged so the model only rereads what changed (1.4 s down to 0.35 s to start answering), and it is loaded the moment he hears "Hey Jibo".
