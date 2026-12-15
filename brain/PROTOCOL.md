# jibo-agent ⇄ brain protocol (v1)

One WebSocket: robot skill → `ws://127.0.0.1:8020/agent` (reaches the box through the SSH reverse tunnel). JSON text frames; binary frames only for utterance audio. Unknown `type`s are logged and ignored by both sides.

Every message: `{ "type": "...", ... }`. `turn` = id of one conversational exchange (robot creates it when it starts listening). `req` = id of one box→robot request that expects an answer.

## Robot → box
| type | fields | when |
|---|---|---|
| `hello` | `robot`, `version`, `caps[]` | on connect |
| `context` | `speaker` (Jibo person id or null), `verified` (bool: high-confidence voice **and** that person's face visible), `people[]` (ids of recognized people present), `sound_dir` (rad, robot frame, or null), `room {light, noise, activity}`, `battery {level, plugged}`, `held` (bool), `privacy` (bool) | on connect and whenever it changes (throttled ≤ 1/s) |
| `utterance` | `turn`, `text`, `confidence`, `speaker`, `verified`, `followup` (bool) | on-board STT finished; `followup` = heard without "Hey Jibo", so the brain may decide it wasn't for him |
| `audio.start` | `turn`, `rate` (16000), `format` (`s16le`), `speaker` | box-STT mode: utterance audio follows |
| *(binary)* | raw PCM chunk | between `audio.start` and `audio.end` |
| `audio.end` | `turn` | end of utterance audio |
| `confirm.result` | `req`, `ok`, `by` (`touch`/`voice`/`timeout`/`cancelled`/`privacy`), `speaker`, `verified`, `people[]` | answer to `confirm.request` |
| `cancel` | `turn` | wake word / head touch interrupted the turn |
| `event` | `name`, `data` | see below |
| `result` | `req`, `ok`, `data` or `error` | answer to an `act` with a `req`, or to a `reminder` |
| `photo` | `req`, `jpeg` (base64) or `error` | answer to `photo.request` |

Event names: `head_touch`, `screen_tap`, `person_arrived`, `person_left`, `person_recognized`, `loud_noise`, `picked_up`, `put_down`, `plugged_in`, `unplugged`, `battery_low`, `privacy_on`, `privacy_off`, `timer_done`.
`person_arrived` data: `{people: [ids now present], arrived: [ids newly in view]}`. Sent once per recognized person coming into view; the box decides whether to greet.

## Box → robot
| type | fields | robot does |
|---|---|---|
| `say` | `turn`, `seq`, `esml` | queue and speak in order (ESML: anims, styles, sfx) |
| `transcript` | `turn`, `text` | box-STT result, for the screen |
| `screen` | `turn`, `view`, `data` | render view: `answer`, `list`, `timer`, `photo`, `status`, `eye` |
| `confirm.request` | `req`, `prompt` | before a risky tool runs: Jibo says the prompt after what he's saying, then waits 10 s for a head touch or a spoken yes |
| `act` | `req?`, `action`, … | `look {target: left/right/up/down/center/speaker}`, `anim {category?, name?, filter?}`, `volume {level 0–1}`, `timer.set {id, seconds, label}`, `timer.cancel {id}` |
| `reminder` | `req`, `esml`, `title`, `body` | if he's free: say it, show the card, reply `result {ok: true}`. Busy or in privacy mode: `result {ok: false}`, and the box tries again a few seconds later |
| `photo.request` | `req`, `camera?` | show camera indicator, take a 1280×720 photo, reply `photo` |
| `turn.end` | `turn`, `followup` (bool), `ignored` (bool) | after speech queue drains: listen again without wake word if `followup`; `ignored` = it wasn't for him, so no happy look either |
| `ping` | | reply `pong` |

## Rules
- The robot never waits on the box: it animates, tracks, listens and handles local commands regardless.
- A new `utterance`/`audio.start` or a `cancel` aborts the box's current turn; `say`s for an old turn are dropped by the robot.
- The box may send `say` + `turn.end` with `turn: "proactive-…"`; the robot delivers it when appropriate (not mid-conversation, not in privacy mode). Greetings use `proactive-greet-…` with `turn.end {followup: true}`, so Jibo listens for the reply.
- Access is decided on the box from `speaker` + `verified` (see wiki page 5, "People and access"). The robot only reports who it recognizes; it never grants anything.
- `confirm.result` is evidence, not permission: the box accepts only a touch while an owner is in view, or a spoken yes from the verified owner. The prompt is worded by the box's code, never by the model.
- Photos are sent only in reply to `photo.request`; raw audio only between `audio.start`/`audio.end` for one utterance.
