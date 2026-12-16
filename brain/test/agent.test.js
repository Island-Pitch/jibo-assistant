// The on-robot skill (skill/jibo-agent) against a mock Jibo SDK and a fake brain. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import WebSocket, { WebSocketServer } from 'ws';

const { createAgent, listenJetstream } = createRequire(import.meta.url)('../../skill/jibo-agent/jibo-agent.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await sleep(5); } };

// minimal PIXI for cards
class Obj { addChild(c) { (this.children ??= []).push(c); } on() {} destroy() {} beginFill() {} drawRect() {} endFill() {} drawRoundedRect(...r) { this.rect = r; } }
class Text extends Obj { // fake measuring: ~0.5 em per character, wrapped to wordWrapWidth
  constructor(text, style) { super(); this.text = text; this.style = style; }
  get height() { const perLine = Math.floor(this.style.wordWrapWidth / (this.style.fontSize * 0.5)); return Math.ceil(Math.max(1, this.text.length) / perLine) * this.style.lineHeight; }
}
globalThis.PIXI = { Container: Obj, Graphics: Obj, Text };

const spoken = [], leds = [], stage = [], heard = [];
let speaker = null, volume = 5, wake, touchOn, touchOff, touchChanged, face, present = [], battery = 80, plugIn, unplug;
// a tracked face as the LPS service reports it: newest input last, each with scored hypotheses per source
const faceOf = (name, confidence = 0.7, kind = 'face') => ({ id: 1, id_summary: { name, kind: 'fused', confidence: 0.5 },
  identity_inputs: [{ ts: [10, 5], quality: 1, hypotheses: [{ name, kind, confidence }, { name: 'someone-else', kind, confidence: 0.3 }] }] });
const hotword = []; let hotwordFails = false;
const trained = [], finder = [];
const played = [], modes = []; let baseMode; // modes: the attention modes held right now, newest last
let light = 0.5;
let beeps = true, refuse = 1;
let sound = null; const looks = [];
const picLog = [];
let lastKeys;
const pic = (name, holdSafeKF, ...metaTerms) => ({ name, meta: { holdSafeKF, metaTerms }, createFromConfig: (c) => { let end; const p = new Promise((r) => { end = r; });
  return Promise.resolve({ keysAnimation: lastKeys = { layers: [{ offset: 0, startTime: 0, attach: false, instance: { framerate: 30, pivot: {}, frames: [], gotoAndStop(k) { this.frames.push(k); } } }], update() {}, instance: { resume: () => { picLog.push(`end ${name}`); end('STOPPED'); } } }, stop: () => { picLog.push(`stop ${name}`); end('STOPPED'); },
    play: () => { if (refuse-- > 0) return Promise.resolve('REJECTED'); picLog.push(`show ${name} ${c.duration}`); return p; } }); } });
const pics = [pic('emoji-tv-hf-01', 37, 'hf', 'tv'), pic('Emoji_TV', 41, 'tv'), pic('emoji-crown-hf-01', 37, 'hf', 'crown')];
const jibo = {
  action: { _runtime: { goalProviders: [{ name: 'Snuggle', dispose() { assert.fail('only the head touch one'); } }, { name: 'Head Touch Goal Provider', dispose() { beeps = false; } }] } },
  embodied: { speech: { speak: (e) => { spoken.push(e); return sleep(5); }, stop() {} } },
  expression: { setLEDColor: (c) => leds.push(c), AttentionMode: { OFF: 0, NAP: 3, SPEAKING: 5, ATTRACTABLE: 7, COMMAND: 9 },
    setAttentionMode: (m) => { baseMode = m; return Promise.resolve(); },
    pushAttentionMode: (m) => { modes.push(m); return Promise.resolve({ release() { modes.splice(modes.lastIndexOf(m), 1); } }); }, acquireTarget: (t) => { looks.push(t.position); return Promise.resolve({ promise: Promise.resolve() }); }, features: { head: { direction: { x: 1, y: 0, z: 0 } } } },
  jetstream: { cancelAnyTurn() {}, setHotwordMode: (m) => { hotword.push(m); return { activated: hotwordFails ? Promise.reject(new Error('no')) : Promise.resolve(), release: () => { hotword.push('normal'); return Promise.resolve(); } }; }, types: { HotwordListenMode: { HJ_Only: 1 } }, events: { hjHeard: { on: (f) => { wake = f; } } } },
  lps: { getClosestAudibleEntity: () => sound, identity: { getActiveSpeaker: () => speaker, getVisibleFaces: () => new Map(present.map((p, i) => [i, p.identity_inputs ? p : faceOf(p)])),
    events: { hjEvent: { on() {} }, visibleFaceStarted: { on: (f) => { face = f; } } } },
    detector: { ambientAudioSpike: { trigger: { on() {} } } }, get lightingLevel() { return light; } },
  system: { getBatteryLevel: () => battery, pluggedIn: true, events: { touchOn: { on: (f) => { touchOn = f; } }, touchOff: { on: (f) => { touchOff = f; } }, touchChanged: { on: (f) => { touchChanged = f; } }, pluggedIn: { on: (f) => { plugIn = f; } }, unplugged: { on: (f) => { unplug = f; } } } },
  animDB: { query: (q) => ({ matching: pics.filter((p) => p.meta.metaTerms.includes(q.includeMeta[0])) }), getAnimByName: (n) => ({ createFromConfig: () => Promise.resolve({ play: () => { played.push(n); return sleep(5); }, stop() {} }) }) },
  volume: { get currentVolume() { return volume; }, changeVolume: (_k, v) => { volume = v; } },
  face: { stage: { addChild: (c) => stage.push(c), removeChild: (c) => stage.splice(stage.indexOf(c), 1) } },
  ics: { removeIdentity: (_p, cb) => cb(), createIdentity: (_p, cb) => cb(), sendTrainingRequest: (p, cb) => { trained.push(p.name); cb(trained.length % 2 ? 'detect-0' : null); } },
  media: { setViewfinder: (on, ...rest) => { finder.push(on); rest.at(-1)?.(); }, takePhoto: (cb) => cb(null, { url: 'photo://1' }) },
  loader: { load: (_o, cb) => cb(null, Buffer.from('JPEGDATA')) },
};

// fake brain
let wss, brain, agent;
const fromRobot = [];
const nextHeard = [];
let slowListen = 0;
const listen = async () => { heard.push(1); const t = nextHeard.shift() ?? ''; if (slowListen) await sleep(slowListen); return t; };
// one wake + utterance, waiting until the skill has heard it (a wake word during listening is ignored, as on the robot)
const say = async (text) => { nextHeard.push(text); wake(); await until(() => !nextHeard.length); await sleep(10); };
const setVolumeTo = (v) => { volume = v; };
const tap = () => { touchOn([true]); touchOff([false]); };
const hold = async (want) => { touchOn([true]); await until(() => agent._state().privacy === want); touchOff([false]); await sleep(10); };
const stroke = () => { touchOn([true, false]); touchChanged([false, true]); touchOff([false, false]); };
const lastOf = (type) => fromRobot.filter((m) => m.type === type).at(-1);

before(async () => {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  wss.on('connection', (ws) => { brain = ws; ws.on('message', (d) => fromRobot.push(JSON.parse(d))); });
  agent = createAgent(jibo, { bodyUrl: false, motorQuietMs: 30, settleMs: 60, touchQuietMs: 30, snapMs: 5, petMs: 20, pictureMs: 20, offlineMs: 50, heldMs: 20, holdMs: 80, arrivalDelayMs: 5, WebSocket, listen, url: `ws://127.0.0.1:${wss.address().port}/agent` });
  agent.start();
  await until(() => fromRobot.some((m) => m.type === 'hello'));
});
after(() => { agent.stop(); wss.close(); });
const toRobot = (m) => brain.send(JSON.stringify(m));

test('says hello and context on connect', () => {
  assert.equal(fromRobot[0].type, 'hello');
  const ctx = lastOf('context');
  assert.deepEqual(ctx.battery, { level: 0.8, plugged: true });
});

test('wake word → on-board listen → utterance → speech in order → follow-up listen', async () => {
  await say('what is the capital of France');
  await until(() => lastOf('utterance'));
  const { turn, text } = lastOf('utterance');
  assert.equal(text, 'what is the capital of France');
  toRobot({ type: 'say', turn, seq: 0, esml: 'Paris.' });
  toRobot({ type: 'say', turn, seq: 1, esml: "<anim cat='happy'/> Lovely city." });
  toRobot({ type: 'say', turn: 'old-turn', seq: 0, esml: 'stale' });
  const before = heard.length;
  toRobot({ type: 'turn.end', turn, followup: true });
  await until(() => heard.length > before); // listened again after speaking
  assert.deepEqual(spoken.slice(-2), ['Paris.', "<anim cat='happy'/> Lovely city."]);
  assert.ok(!spoken.includes('stale'));
});

test('screen card, animation, timer, volume', async () => {
  await say('show me a list');
  await until(() => lastOf('utterance')?.text === 'show me a list');
  const { turn } = lastOf('utterance');
  toRobot({ type: 'screen', turn, view: 'list', data: { title: 'Groceries', items: ['eggs', 'milk'] } });
  toRobot({ type: 'act', req: 'r1', action: 'anim', category: 'dance', filter: 'music' });
  toRobot({ type: 'act', action: 'volume', level: 1 });
  toRobot({ type: 'act', action: 'timer.set', id: 't1', seconds: 0.05, label: 'tea' });
  await until(() => lastOf('event')?.name === 'timer_done');
  assert.equal(lastOf('result').req, 'r1');
  assert.ok(spoken.includes("<anim cat='dance' filter='music'/>"));
  assert.ok(spoken.some((s) => s.includes('Your tea timer is done!')));
  assert.equal(volume, 10);
  assert.equal(stage.length, 0, 'timer card replaced the list card, then cleared when done');
});

test('photo request returns base64 JPEG', async () => {
  toRobot({ type: 'photo.request', req: 'r2' });
  await until(() => lastOf('photo'));
  assert.equal(Buffer.from(lastOf('photo').jpeg, 'base64').toString(), 'JPEGDATA');
});

test('local commands never reach the brain; in privacy mode only the wake word is heard, and only a head hold ends it', async () => {
  const sent = () => fromRobot.filter((m) => m.type === 'utterance').length;
  const n = sent();
  await say('what time is it');
  await say('stop listening');
  await until(() => agent._state().privacy);
  assert.equal(lastOf('event').name, 'privacy_on');
  assert.equal(hotword.at(-1), 1, 'wake word only: nothing is streamed for speech-to-text');
  await until(() => spoken.some((x) => /hold your hand on my head/.test(x)) && !agent._state().speaking);
  nextHeard.length = 0; nextHeard.push('privacy off');
  wake(); await sleep(30);
  assert.equal(nextHeard.length, 1, 'the wake word does not start listening');
  nextHeard.length = 0;
  assert.ok(agent._state().privacy);
  toRobot({ type: 'photo.request', req: 'r3' });
  await until(() => lastOf('photo').req === 'r3');
  assert.equal(lastOf('photo').error, 'privacy mode');
  await hold(false);
  await until(() => !agent._state().privacy);
  assert.equal(sent(), n, 'no utterance left the robot');
  assert.ok(spoken.some((s) => s.startsWith("It's ")));
});

test('wake word or head touch interrupts a turn and cancels it on the brain', async () => {
  await say('tell me a long story');
  await until(() => lastOf('utterance')?.text === 'tell me a long story');
  const { turn } = lastOf('utterance');
  toRobot({ type: 'say', turn, seq: 0, esml: 'Once upon a time.' });
  await until(() => spoken.at(-1) === 'Once upon a time.');
  tap();
  await until(() => lastOf('cancel')?.turn === turn);
  await until(() => played.at(-1) === 'surprised_01'); // a little "oh!" when interrupted
  toRobot({ type: 'say', turn, seq: 1, esml: 'The end.' });
  await sleep(30);
  assert.notEqual(spoken.at(-1), 'The end.');
});

test('confirm.request: speaks the question, a head touch confirms, a spoken "no" refuses', async () => {
  toRobot({ type: 'confirm.request', req: 'k1', prompt: 'Unlock the front door?' });
  await until(() => spoken.at(-1) === 'Unlock the front door? Touch my head or say yes.');
  await sleep(20);
  touchOn([true]);
  await until(() => lastOf('confirm.result')?.req === 'k1');
  assert.equal(lastOf('confirm.result').ok, true);
  assert.equal(lastOf('confirm.result').by, 'touch');

  nextHeard.push('no thanks');
  toRobot({ type: 'confirm.request', req: 'k2', prompt: 'Open the garage?' });
  await until(() => lastOf('confirm.result')?.req === 'k2');
  assert.deepEqual([lastOf('confirm.result').ok, lastOf('confirm.result').by], [false, 'voice']);

  nextHeard.push('yes please');
  toRobot({ type: 'confirm.request', req: 'k3', prompt: 'Open the garage?' });
  await until(() => lastOf('confirm.result')?.req === 'k3');
  assert.equal(lastOf('confirm.result').ok, true);
});

test('confirm.request in privacy mode is refused without asking', async () => {
  await say('privacy mode');
  const n = spoken.length;
  toRobot({ type: 'confirm.request', req: 'k4', prompt: 'Unlock?' });
  await until(() => lastOf('confirm.result')?.req === 'k4');
  assert.equal(lastOf('confirm.result').ok, false);
  assert.ok(!spoken.slice(n).some((x) => x.startsWith('Unlock?')));
  await hold(false);
});

test('reports each recognized person once when they come into view', async () => {
  const arrivals = () => fromRobot.filter((m) => m.type === 'event' && m.name === 'person_arrived');
  const n = arrivals().length;
  present = ['p1'];
  face();
  await until(() => arrivals().length === n + 1);
  assert.deepEqual(arrivals().at(-1).data, { people: ['p1'], arrived: ['p1'] });
  face();
  await sleep(30);
  assert.equal(arrivals().length, n + 1, 'same person, no new event');
  present = ['p1', 'p2'];
  face();
  await until(() => arrivals().length === n + 2);
  assert.deepEqual(arrivals().at(-1).data.arrived, ['p2']);
  present = [];
});

test('a greeting from the brain is spoken, then Jibo listens for the reply', async () => {
  const heardBefore = heard.length;
  toRobot({ type: 'say', turn: 'proactive-greet-1', seq: 0, esml: 'Welcome back!' });
  toRobot({ type: 'turn.end', turn: 'proactive-greet-1', followup: true });
  await until(() => heard.length > heardBefore);
  assert.equal(spoken.at(-1), 'Welcome back!');
});

// ---------- instant reactions ----------
test('reacts instantly: notices the wake word, thinks while waiting, smiles when done', async () => {
  played.length = 0;
  await say('what is a robot');
  assert.deepEqual(played.slice(0, 2), ['surprised_00', 'Thinking_00']);
  const { turn } = lastOf('utterance');
  toRobot({ type: 'say', turn, seq: 0, esml: 'A machine like me.' });
  toRobot({ type: 'turn.end', turn, followup: false });
  await until(() => played.at(-1) === 'eye_happy_00');
});

test('silence after "Hey Jibo" gets a puzzled "Sorry?" and exactly one more try', async () => {
  const h = heard.length, utterances = fromRobot.filter((m) => m.type === 'utterance').length;
  await say(''); // nothing heard
  await until(() => heard.length === h + 2);
  assert.ok(spoken.includes("<anim name='Curious_01' nonBlocking='true'/> Sorry?"));
  await sleep(50);
  assert.equal(heard.length, h + 2, 'no third try');
  assert.equal(fromRobot.filter((m) => m.type === 'utterance').length, utterances);
});

// ---------- old battery ----------
test('old battery: says so when unplugged, no dancing, warns early, dances again when plugged in', async () => {
  unplug();
  await until(() => spoken.some((x) => x.includes("I'm on my battery now")));
  await until(() => lastOf('event')?.name === 'unplugged');
  toRobot({ type: 'act', action: 'anim', category: 'dance', filter: 'music' });
  await until(() => spoken.at(-1).startsWith("I'd better not do that"));
  battery = 45;
  agent._checkBattery();
  await until(() => spoken.at(-1).includes('battery is getting low'));
  await until(() => lastOf('event')?.name === 'battery_low');
  const n = spoken.length;
  agent._checkBattery();
  await sleep(20);
  assert.equal(spoken.length, n, 'warns once');
  plugIn();
  toRobot({ type: 'act', action: 'anim', category: 'dance' });
  await until(() => spoken.at(-1) === "<anim cat='dance'/>");
  battery = 80;
});

// ---------- lower-third cards ----------
test('cards sit below the eye, and long content is trimmed to fit', async () => {
  toRobot({ type: 'screen', view: 'list', data: { title: 'Shopping', items: ['eggs', 'milk', 'bread', 'rice', 'tea', 'jam', 'oats', 'figs'] } });
  await until(() => stage.length && stage.at(-1).children?.length > 2);
  const c = stage.at(-1);
  assert.ok(c.children[0].rect[1] >= 400, 'panel starts below the eye');
  const items = c.children.slice(2).map((t) => t.text);
  assert.equal(items.length, 6);
  assert.equal(items.at(-1), '•  +3 more');
  toRobot({ type: 'screen', view: 'answer', data: { title: 'Long', body: 'word '.repeat(300) } });
  await until(() => stage.at(-1).children?.[2]?.text.endsWith('…'));
  const body = stage.at(-1).children[2];
  assert.ok(body.height <= 270 - 92 - 16, `body fits (${body.height})`);
});

// ---------- touch ----------
test('touch: a tap interrupts, a stroke never does', async () => {
  await say('tell me about stars');
  const { turn } = lastOf('utterance');
  toRobot({ type: 'say', turn, seq: 0, esml: 'Stars are suns.' });
  toRobot({ type: 'say', turn, seq: 1, esml: 'Some are huge.' });
  await until(() => spoken.at(-1) === 'Stars are suns.');
  stroke();
  await sleep(30);
  assert.ok(lastOf('cancel')?.turn !== turn, 'stroke did not cancel');
  assert.equal(lastOf('event').data.kind, 'stroke');
  await until(() => spoken.at(-1) === 'Some are huge.');
});

test('a picture is held from its sentence until he has finished talking, and goes at once when interrupted', async () => {
  await say('tell me about tv');
  const { turn } = lastOf('utterance');
  toRobot({ type: 'say', turn, seq: 0, esml: "I like <anim cat='emoji' filter='&(tv)' layers='!(audio)' nonBlocking='true'/> tv." });
  await until(() => picLog.length); // refused once, tried again
  assert.deepEqual(picLog, ['show Emoji_TV 450']);
  assert.match(spoken.at(-1), /^I like +tv\.$/);
  toRobot({ type: 'say', turn, seq: 1, esml: 'It is fun.' });
  await until(() => spoken.at(-1) === 'It is fun.');
  await sleep(60);
  assert.equal(picLog.length, 1, 'still up');
  const mc = lastKeys.layers[0].instance; // frozen at 1 s: he must keep it moving, between the held frame and part of its build
  for (let i = 0; i < 25; i++) { lastKeys.update(1, {}); await sleep(100); }
  assert.equal(mc.frames[0], 30); assert.ok(Math.min(...mc.frames) >= 12 && Math.min(...mc.frames) < 16, 'moved back: ' + mc.frames);
  assert.ok(mc.rotation !== 0, 'sways');
  toRobot({ type: 'turn.end', turn });
  await until(() => picLog.at(-1) === 'end Emoji_TV');
  await say('and a crown');
  const t2 = lastOf('utterance').turn;
  toRobot({ type: 'say', turn: t2, seq: 0, esml: "<anim cat='emoji' filter='&(crown)' layers='!(audio)' nonBlocking='true'/> A crown." });
  await until(() => picLog.at(-1) === 'show emoji-crown-hf-01 450');
  wake();
  assert.equal(picLog.at(-1), 'stop emoji-crown-hf-01');
  await sleep(50);
});

test('touch: petting him while idle: a lean to that side, or a tickle', async () => {
  await sleep(80); // let the last turn finish
  const moves = () => played.filter((n) => !/^ei_/.test(n));
  const touch = async (...steps) => { const n = moves().length; touchOn(steps[0]); steps.slice(1).forEach((s) => touchChanged(s)); touchOff([]); await until(() => moves().length > n); await sleep(60); return moves().at(-1); };
  const purrs = () => played.filter((n) => /^ei_/.test(n));
  assert.match(await touch([true, false], [false, true]), /^HeadTouch_Left_02$/);
  assert.match(await touch([0, 0, 0, true], [0, 0, 0, 0, true]), /^HeadTouch_Right_02$/);
  assert.ok(purrs().length && purrs().every((n) => /^ei_purring_0[346]$/.test(n)), purrs().join());
  await sleep(150);
  const before = purrs().length;
  assert.match(await touch([0, 0, 0, 0, 0, true]), /^Tickle_Head_0[1-4]$/);
  assert.equal(purrs().length, before, 'a tickle giggles, no purr');
  assert.match(await touch([true]), /^HeadTouch_Left_02$/, 'a light pat');
  await sleep(150);
  const n = moves().length;
  touchOn([true]); // he starts while the hand is still there, not when it leaves
  await until(() => moves().length > n);
  touchOff([]);
  assert.equal(beeps, false, 'stock touch sounds are off');
});

test('touch: holding his head toggles privacy mode on, and back off', async () => {
  touchOn([true]);
  await until(() => agent._state().privacy);
  touchOff([false]);
  await until(() => /Privacy mode is on/.test(spoken.at(-1)));
  touchOn([true]);
  await until(() => !agent._state().privacy);
  touchOff([false]);
  assert.equal(spoken.at(-1), "I'm back.");
});

// ---------- reflexes & moods ----------
test('startles at a loud noise when idle, but not twice in a row', async () => {
  await sleep(20);
  const n = played.filter((x) => x === 'scared_00').length;
  agent._noise();
  agent._noise();
  await sleep(20);
  assert.equal(played.filter((x) => x === 'scared_00').length, n + 1);
  assert.equal(lastOf('event').name, 'loud_noise');
});

test('picked up: a lift or a tilt counts; a bump, petting or his own dancing does not', async () => {
  const still = { pelvis: { vel: 0 }, torso: { vel: 0 }, neck: { vel: 0 } }, turning = { ...still, torso: { vel: 2 } };
  const rest = { gyro: [0.1, 0.1, 0], acc: [0.2, 0.3, -9.62], up: [0, 0.05, 0.99] }, shaken = { ...rest, gyro: [0.5, 0.3, 0] }, tipped = { ...rest, up: [0.5, 0, 0.86] };
  const feed = async (imu, ms, axis) => { for (const t = Date.now(); Date.now() - t < ms;) { if (axis) agent._axis(axis); agent._imu(imu); await sleep(5); } };
  const held = () => agent._state().held;
  await feed(shaken, 50); // no motor readings yet: can't tell, so ignore it
  assert.equal(held(), false);
  await feed(shaken, 100, turning); // dancing
  assert.equal(held(), false);
  await feed(rest, 60, still);
  touchOn([true]); await feed(shaken, 50, still); touchOff([false]); // petting
  assert.equal(held(), false);
  await feed(rest, 60, still);
  agent._imu({ ...rest, acc: [0.2, 0.3, -11.8] }); await feed(rest, 60, still); // a hand landing on him: one hard jolt
  assert.equal(held(), false);
  for (let i = 0; i < 4; i++) { await feed(shaken, 1, still); await feed(rest, 12, still); } // patting without a touch reading
  assert.equal(held(), false);
  await feed(shaken, 200, still);
  assert.equal(held(), true);
  await until(() => /whoa|hey|ooh|oh my|yikes|whee|easy/i.test(spoken.at(-1)) && played.includes('surprised_02'));
  await until(() => lastOf('event')?.name === 'picked_up');
  await feed(rest, 250, still);
  await until(() => lastOf('event')?.name === 'put_down');
  assert.equal(lastOf('context').held, false);
  await feed(tipped, 150, turning); // tipped over while dancing
  assert.equal(held(), true);
  await feed(rest, 250, still);
  assert.equal(held(), false);
});

test('night mode: dark room lowers the voice and dims the ring; morning restores', async () => {
  setVolumeTo(8);
  light = 0.001;
  agent._tick();
  assert.equal(agent._state().night, false, 'one dark reading is not enough');
  agent._tick();
  assert.equal(agent._state().night, true);
  assert.equal(volume, 3);
  assert.ok(leds.at(-1).every((c) => c <= 0.3));
  await until(() => lastOf('context').night === true);
  light = 0.8;
  agent._tick();
  assert.equal(agent._state().night, false);
  assert.equal(volume, 8);
});

test('attention: looks toward sounds by default, only at the person while talking', async () => {
  assert.equal(baseMode, 7);
  await until(() => !modes.length);
  await say('tell me a fact');
  const { turn } = lastOf('utterance');
  toRobot({ type: 'say', turn, seq: 0, esml: 'Bees can count.' });
  await until(() => spoken.at(-1) === 'Bees can count.');
  await sleep(20);
  assert.deepEqual(modes, [5], 'held between sentences too');
  toRobot({ type: 'turn.end', turn, followup: false });
  await until(() => !modes.length);
});

test('a follow-up from the side turns him that way; old or straight-ahead sound does not', async () => {
  const followup = async (id, steps) => {
    await say('tell me a fact');
    const { turn } = lastOf('utterance');
    slowListen = 700; looks.length = 0; sound = steps.shift();
    toRobot({ type: 'say', turn, seq: 0, esml: `Fact ${id}.` });
    toRobot({ type: 'turn.end', turn, followup: true });
    await until(() => agent._state().listening);
    for (const s of steps) { await sleep(250); sound = s; }
    await until(() => !agent._state().listening);
    slowListen = 0; sound = null;
    return looks.slice();
  };
  const at = (x, y, confidence) => ({ position: { x, y, z: 0.1 }, confidence });
  assert.deepEqual(await followup(1, [at(1, 0, 0.02), at(-1, -0.5, 0.16)]), [{ x: -1, y: -0.5, z: 0.4 }]);
  assert.deepEqual(await followup(2, [at(-1, -0.5, 0.2), at(-1, -0.5, 0.15)]), [], 'fading: from before he listened');
  assert.deepEqual(await followup(3, [at(1, 0, 0.02), at(1, 0.1, 0.16)]), [], 'already facing them');
});

test('a follow-up is marked as one, and if it was the TV he goes back to idle without a happy look', async () => {
  await say('tell me a fact');
  const first = lastOf('utterance');
  assert.equal(first.followup, false);
  nextHeard.push('markets closed higher');
  toRobot({ type: 'turn.end', turn: first.turn, followup: true });
  await until(() => lastOf('utterance').turn !== first.turn);
  const tv = lastOf('utterance'), said = spoken.length;
  assert.equal(tv.followup, true);
  const happy = () => played.filter((n) => n === 'eye_happy_00').length, before = happy();
  toRobot({ type: 'turn.end', turn: tv.turn, followup: false, ignored: true });
  await until(() => !agent._state().turn);
  await sleep(40);
  assert.equal(happy(), before); assert.equal(spoken.length, said); assert.equal(agent._state().listening, false);
});

test('privacy mode closes his eye, keeps it closed, and a head hold opens it again', async () => {
  let opened = 0;
  jibo.expression.dofs = { SCREEN: 'screen' };
  jibo.expression.centerRobot = (o) => { if (o.dofs === 'screen') opened++; return Promise.resolve(); };
  const from = played.length, since = () => played.slice(from).filter((n) => n !== 'surprised_00'); // the wake look
  await say('privacy mode');
  await until(() => agent._state().nap && modes.includes(3) && !agent._state().speaking && !modes.includes(5));
  assert.deepEqual(modes, [3], 'still settled after he said so');
  await until(() => since().includes('Sleeping_Idle_01'));
  const saidBefore = spoken.length;
  agent._react('surprised_01');
  toRobot({ type: 'act', action: 'anim', category: 'dance' });
  await sleep(20);
  assert.deepEqual(since(), ['relaxed-aware-to-sleep', 'Sleeping_Idle_01'], 'nothing else may open his eye');
  assert.equal(spoken.length, saidBefore, 'animation actions are ignored in privacy mode');
  assert.equal(opened, 0);
  await hold(false);
  await until(() => !modes.includes(3) && opened === 1);
  assert.equal(agent._state().nap, false);
  assert.ok(spoken.at(-1).includes("I'm back."));
  delete jibo.expression.centerRobot; delete jibo.expression.dofs;
});

test('waking from privacy while a sleep clip is still loading waits for its late stop before opening the eye', async () => {
  const realGet = jibo.animDB.getAnimByName;
  const order = [];
  let finishLoad;
  jibo.expression.dofs = { SCREEN: 'screen' };
  jibo.expression.centerRobot = (o) => { if (o.dofs === 'screen') order.push('reset'); return Promise.resolve(); };
  jibo.animDB.getAnimByName = (n) => n !== 'Sleeping_Idle_01' ? realGet(n) : {
    createFromConfig: () => new Promise((r) => { finishLoad = () => r({ play() { return sleep(5); }, stop() { order.push('stop'); return Promise.resolve(); } }); }),
  };
  try {
    await say('privacy mode');
    await until(() => finishLoad);
    await hold(false);
    await sleep(20);
    assert.deepEqual(order, [], 'screen is not reset before the loading clip stops');
    finishLoad();
    await until(() => order.length === 2);
    assert.deepEqual(order, ['stop', 'reset']);
  } finally {
    jibo.animDB.getAnimByName = realGet;
    delete jibo.expression.centerRobot; delete jibo.expression.dofs;
  }
});

test('brain offline: sleepy look, dim amber ring, says so on wake; recovers on reconnect', async () => {
  brain.terminate();
  await until(() => agent._state().offline);
  assert.ok(played.includes('Idle_Drifting_02'));
  assert.deepEqual(leds.at(-1), [0.12, 0.05, 0]);
  await say('what is the weather');
  assert.ok(spoken.at(-1).includes("My brain's napping"));
  await until(() => agent._state().connected && !agent._state().offline, 5000);
});

// ---------- live timer countdown ----------
test('timer card counts down live, and "how much time is left" is answered on board', async () => {
  await until(() => !agent._state().speaking && !agent._state().queue && !agent._state().listening);
  await sleep(50); // the last line's card is gone
  toRobot({ type: 'act', action: 'timer.set', id: 'pasta', seconds: 125, label: 'pasta' });
  await until(() => stage.at(-1)?.timer && stage.at(-1).children[2].text === '2:05');
  await until(() => stage.at(-1).children[2].text === '2:04', 2500);
  const utterances = fromRobot.filter((m) => m.type === 'utterance').length;
  await say('how much time is left');
  await until(() => /^2 minutes and \d+ seconds on the pasta timer left\.$/.test(spoken.at(-1)));
  assert.equal(fromRobot.filter((m) => m.type === 'utterance').length, utterances, 'never sent to the brain');
  toRobot({ type: 'act', action: 'timer.cancel', id: 'pasta' });
  await until(() => !stage.some((c) => c.timer));
  await say('how long is left on my timer');
  await until(() => spoken.at(-1) === "You don't have any timers running.");
});

test('owner check: a well-known voice waits briefly for its face (the camera lags), then is verified', async () => {
  speaker = { idInfo: { accepted: true, id: 'p-owner', highConfidence: true } };
  present = [];
  setTimeout(() => { present = ['p-owner']; }, 300);
  await say('who am I');
  await until(() => lastOf('utterance')?.text === 'who am I');
  const u = lastOf('utterance');
  assert.equal(u.speaker, 'p-owner');
  assert.equal(u.verified, true);
  toRobot({ type: 'turn.end', turn: u.turn });
  speaker = null; present = [];
});

test('"Hey Jibo" during a follow-up listen takes over, and the old result is dropped', async () => {
  let endOld;
  const real = nextHeard.splice(0);
  await until(() => !agent._state().listening);
  nextHeard.push(new Promise((r) => { endOld = r; }));
  wake(); await sleep(10);                       // first listen hangs (noisy room)
  nextHeard.push('are you awake'); wake();       // second wake word must not be ignored
  await until(() => lastOf('utterance')?.text === 'are you awake');
  endOld('old noise'); await sleep(20);
  assert.equal(lastOf('utterance').text, 'are you awake');
  toRobot({ type: 'turn.end', turn: lastOf('utterance').turn });
  nextHeard.push(...real);
});

test('follow-up turns never ignore the wake word and are capped; an interrupted wake turn waits for the new one', async () => {
  let opts, onResult;
  const js = { startLocalTurn: (o) => { opts = o; return Promise.resolve({ promise: Promise.resolve({ status: 'SUCCEEDED', result: { asr: { text: 'yes' } } }), cancel() {} }); },
    events: { globalTurnResult: { on: (f) => { onResult = f; }, off() {} } } };
  assert.equal(await listenJetstream({ jetstream: js }, 8000, false), 'yes');
  assert.ok(!opts.ignoreHJ && opts.maxSpeechTimeout > 0);
  const p = listenJetstream({ jetstream: js }, 8000, true);
  onResult({ status: 'INTERRUPTED' });
  onResult({ status: 'SUCCEEDED', result: { asr: { text: 'new words' } } });
  assert.equal(await p, 'new words');
});

test('"learn my face": only for a well-known voice; shows the camera, counts 5 good snapshots', async () => {
  speaker = { idInfo: { accepted: true, id: 'p-maybe', highConfidence: false } };
  await say('learn my face');
  await until(() => /know your voice/.test(spoken.at(-1)));
  assert.equal(trained.length, 0);
  speaker = { idInfo: { accepted: true, id: 'p-owner', highConfidence: true } };
  await say('learn my face');
  await until(() => spoken.includes('Got it. I know your face now.'));
  assert.deepEqual(finder, [true, false]);
  assert.equal(trained.length, 10); // half of them failed
  assert.ok(trained.every((n) => n === 'p-owner'));
  speaker = null;
});

test('owner check needs FACE evidence: a voice-only id on a visible face, or a weak face match, is not verified', async () => {
  speaker = { idInfo: { accepted: true, id: 'p-owner2', highConfidence: true } };
  for (const [text, face] of [['open the door', faceOf('p-owner2', 11, 'voice')], ['open it now', faceOf('p-owner2', 0.35)]]) {
    present = [face];
    await say(text);
    await until(() => lastOf('utterance')?.text === text, 5000);
    assert.equal(lastOf('utterance').verified, false, text);
    toRobot({ type: 'turn.end', turn: lastOf('utterance').turn });
    await sleep(20);
  }
  speaker = null; present = [];
});

test('privacy mode says so when it cannot stop listening', async () => {
  hotwordFails = true;
  await hold(true);
  await until(() => /couldn't switch off my listening/.test(spoken.at(-1)));
  hotwordFails = false;
  await hold(false);
});

test('a line his parser rejects is spoken without tags, never dropped', async () => {
  const real = jibo.embodied.speech.speak;
  jibo.embodied.speech.speak = (t) => (/<style/.test(t) ? Promise.reject(new Error('Parsing error: x')) : real(t));
  await say('tell me about burgers');
  await until(() => lastOf('utterance')?.text === 'tell me about burgers', 5000);
  const turn = lastOf('utterance').turn;
  toRobot({ type: 'say', turn, seq: 0, esml: "<style set='news'>Yum <break>burgers.</style>" });
  await until(() => spoken.at(-1) === 'Yum burgers.');
  toRobot({ type: 'turn.end', turn });
  await sleep(20);
  jibo.embodied.speech.speak = real;
});

// ---------- reminders ----------
test('reminder: said with a card when he is free, refused while busy, and "cancel my reminder" goes to the brain', async () => {
  await until(() => !agent._state().speaking);
  const answer = async (req) => { await until(() => lastOf('result')?.req === req); return lastOf('result').ok; };
  toRobot({ type: 'reminder', req: 'm1', esml: "Alex, here's your reminder: call Sam.", title: 'Reminder', body: 'call Sam' });
  assert.equal(await answer('m1'), true);
  await until(() => spoken.at(-1).includes('call Sam'));
  assert.equal(stage.at(-1).children[2].text, 'call Sam');
  await say('cancel my reminder to call Sam');
  await until(() => lastOf('utterance').text.startsWith('cancel my reminder'));
  toRobot({ type: 'reminder', req: 'm2', esml: 'Not now.', title: 'Reminder', body: '' });
  assert.equal(await answer('m2'), false);
  assert.ok(!spoken.includes('Not now.'));
  toRobot({ type: 'turn.end', turn: lastOf('utterance').turn, followup: false });
});
