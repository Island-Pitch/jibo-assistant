# 3 · Robot interfaces (what the brain can drive)

All available once Jibo is in **int-developer** mode. None require the vendor cloud. In our design these are used **by the on-robot skill locally** and are firewalled to loopback ([hardening/](../hardening/README.md)); the box never connects to them directly. Learned mostly from [rom-control](https://github.com/Jibo-Revival-Group/rom-control) (the client library to use), [Jibo-llm](https://github.com/Jibo-Revival-Group/Jibo-llm), [Re-Commander](https://github.com/Jibo-Revival-Group/Re-Commander) and [openjibo-haint](https://github.com/Jibo-Revival-Group/openjibo-haint).

| Port | Service | Used for |
|------|---------|----------|
| **8160** | ROM — Remote Operation Mode (HTTP `/request` + WebSocket `/` + HTTP GET for media) | say, listen, look, display, photo/video, attention, event streams |
| **8088** | On-robot ASR / wake word (`POST /asr_simple_interface`, WS `/simple_port`) | "Hey Jibo" events, on-robot speech-to-text |
| **8089** | On-robot TTS (`POST /tts_speak`) | Speak text in Jibo's own voice without a ROM session |
| 8123 | BEacon (only if converted to 5x1) | Not used in this project |
| 22 | SSH (root) | Admin, logs, file edits |

**No authentication** on 8160/8088/8089 — LAN trust only (see security note in page 2).

## ROM (8160)

### Session
```js
POST http://JIBO:8160/request
{ aco: { version:'1.0', sourceId: APP_ID, commandSet:[...], streamSet:[...],
         keepAliveTimeout:10000, recoveryTimeout:20000,
         remoteConfig:{ hideVisualCue:false, inactivityTimeout:3600000 } } }
ws = new WebSocket('ws://JIBO:8160')
ws.send({ ClientHeader:{...}, Command:{ Type:'StartSession' } })
// → Response.ResponseBody.SessionID
```
Every command frame:
```json
{ "ClientHeader": { "TransactionID": "<md5hex>", "SessionID": "...", "AppID": "...", "Credentials": "", "Version": "1.0" },
  "Command": { "Type": "Say", "ESML": "<speak>Hello</speak>" } }
```
Events: `{ EventHeader:{TransactionID}, EventBody:{ Event:'onStop'|'onError'|'onListenResult'|'onTakePhoto'|'onVideoReady'|'onLookAtAchieved'|... } }`.
Keepalive: `GetConfig` every ~9 s. Commands before a session → 403.

**Use `rom-control` instead of hand-rolling this** (`npm i rom-control`): it handles session, heartbeat, reconnect, transaction IDs.

### Commands

| Need | Command | rom-control |
|------|---------|-------------|
| Speak + animate | `Say {ESML}` — chunk ≲ 450 chars | `client.behavior.say(esml)` |
| Listen | `Listen {MaxSpeechTimeout, MaxNoSpeechTimeout, LanguageCode}` → `onListenResult {Speech}` (stock = cloud ASR; use local mode below) | `client.audio.awaitSpeech({mode:'local', time})` |
| Attention | `SetAttention {Mode: OFF/IDLE/DISENGAGE/ENGAGED/SPEAKING/FIXATED/ATTRACTABLE/MENU/COMMAND}` | `client.behavior.setAttention(...)` |
| Head | `LookAt {Angle:[theta,psi] rad | ScreenCoords:[x,y] (640×480 camera px) | Position:[x,y,z] | Entity:id}` | `track.lookAt()`, look-at helpers |
| Screen | `Display {View:{Type:'Eye'}}`, `{Type:'Text',Text}`, `{Type:'Image', Image:{src:URL}}` | `client.display.showEye() / showText() / showImage(url)` |
| Photo | `TakePhoto {Camera:'left'|'right', Resolution:'highRes'|'medRes'|'lowRes'|'microRes'}` → `onTakePhoto {URI}` → HTTP GET on 8160 | |
| Video | `Video {VideoType:'NORMAL'}` → `onVideoReady {URI}` stream on 8160 | |
| Volume | `SetConfig {Options:{Mixer:0..1}}` | |
| Preload asset | `FetchAsset {URI, Name}` | |
| Cancel | `Cancel {ID: txId}` | |
| Events | `Subscribe {StreamType:'Entity'|'Motion'|'HeadTouch'|'Speech'|'ScreenGesture'}`; ScreenGesture filter `{Type:'Tap'|'Swipe*', Area:{x,y,width,height}}` | auto-subscribed; `client.on('trackCreate', ...)` |

Not in ROM: LED ring, IMU, battery, presence/face-ID events, raw mic audio, an HTML web view — these are available to an **on-robot skill** through the SDK (page 9). Arbitrary audio *is* possible over ROM: `FetchAsset(uri, name)` then `Say` with `<audio path='name'/>`.

### ESML (speech markup)
Raw ROM wraps text in `<speak>`; `rom-control`'s `say()` takes plain text with inline tags (e.g. `say("<anim cat='excited' nonBlocking='true'/> Hi!")`). Animations: `<anim name='...'/>`, `<anim cat='excited' nonBlocking='true'/>`. Full cheat sheet: `esml-reference.js` in [Jibo-llm](https://github.com/Jibo-Revival-Group/Jibo-llm). Have the LLM emit ESML directly, and validate/strip unknown tags before sending.

## Wake word + on-robot ASR (8088)
- Wake word: WS `ws://JIBO:8088/simple_port`, message with `event_type === 'hotphrase'`, `utterances[0].{utterance,score}`.
- The old speech service's local mode, as documented by the community: send ROM `Listen`, then
  ```json
  POST http://JIBO:8088/asr_simple_interface
  {"command":"start","task_id":"...","request_id":"...","audio_source_id":"alsa1","hotphrase":"none","speech_to_text":true}
  ```
  read `speech_to_text_final` → `utterances` on the WS, then `POST {"command":"stop",...}`. Implemented in `Re-Commander/server.js` (~L465–530) and `rom-control` `awaitSpeech({mode:'local'})`.
- **On our robot this could not work offline.** The only recognizers that take free speech are cloud ones (Google, Nuance), and the old service is switched off. So speech to text runs on the box.

## Direct TTS (8089)
```json
POST http://JIBO:8089/tts_speak
{"prompt":"Hello","locale":"en-us","voice":"griffin","mode":"text","outputMode":"stream","samplerate":48000}
```
`griffin` is Jibo's own voice, rendered **on the robot** — keep it; it's the character.

## Screen
The skill draws its own cards and pictures on the robot (PIXI on `jibo.face.stage`, 1280×720). ROM `Display` is still useful for debugging over an SSH `-L` forward.

## How speech reaches the box
Jibo's listening service (jetstream) hears "Hey Jibo", works out who spoke, and streams that one utterance to whatever server its settings name. In `/usr/local/etc/jibo-jetstream-service.json` we point `HubClient.override` at `127.0.0.1:8020`, where the tunnel brings the brain, set `encoding_type` to `LINEAR16` so no Opus decoder is needed, and set `HJLogger.logging_probability` to 0 so he stops saving wake words.

`brain/hub.js` answers on the other end. The message format comes from [OpenJibo](https://github.com/Jibo-Revival-Group/JiboExperiments)'s documentation. Two things we only learned from the robot: he sends an **empty mode** for a normal spoken turn, and he wants his **transaction ID** echoed back.
