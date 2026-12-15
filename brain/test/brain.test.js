// End-to-end: fake OpenAI-compatible LLM + brain + simulated robot. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import WebSocket from 'ws';
import { startBrain, isQuiet } from '../server.js';
import { SentenceBuffer, sanitize, endsWithQuestion } from '../esml.js';
import { openMemory, LEVEL } from '../memory.js';
import { addTool, runTool, nextDue } from '../tools.js';

// ---------- fake LLM ----------
const sse = (res, obj) => !res.destroyed && res.write(`data: ${JSON.stringify(obj)}\n\n`);
const delta = (d) => ({ choices: [{ delta: d }] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function streamText(res, text, pieceMs = 0) {
  for (const piece of text.match(/.{1,7}/gs)) { sse(res, delta({ content: piece })); if (pieceMs) await sleep(pieceMs); }
}
function streamTool(res, name, args) {
  const json = JSON.stringify(args);
  const half = Math.floor(json.length / 2);
  sse(res, delta({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: json.slice(0, half) } }] }));
  sse(res, delta({ tool_calls: [{ index: 0, function: { arguments: json.slice(half) } }] }));
}

const llmCalls = [];
const llmKeys = [];
const fakeLlm = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', async () => {
    const body = JSON.parse(raw);
    llmCalls.push(body);
    llmKeys.push(req.headers.authorization);
    if (!body.stream) { // vision
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { content: 'a cat on a couch' } }], usage: { prompt_tokens: 300, completion_tokens: 5 } }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const msgs = body.messages;
    const last = msgs.at(-1);
    const system = msgs[0].content;
    const user = [...msgs].reverse().find((m) => m.role === 'user').content.toLowerCase();
    if (user.includes('only not_for_me') && user.includes('weather front')) await streamText(res, 'NOT_FOR_ME');
    else if (system.includes('just came into the room')) {
      const name = system.match(/^(\S+) just came into the room/m)[1];
      await streamText(res, system.includes('dentist') ? `Welcome back, ${name}! How was the dentist?` : `Hi ${name}!`);
    } else if (last.role === 'tool') {
      if (user.includes('look')) await streamText(res, `I see ${last.content}`);
      else if (user.includes('unlock')) await streamText(res, `Result: ${last.content}`);
      else if (user.includes('search')) await streamText(res, `Found: ${last.content}`);
      else if (user.includes('bye')) await streamText(res, 'Bye for now!');
      else await streamText(res, 'Done.');
    } else if (user.includes('hello')) {
      await streamText(res, "Hello **there**! How are you today? <anim cat='happy' nonBlocking='true'/>");
    } else if (user.includes('unlock')) {
      streamTool(res, 'unlock_door', { door: 'front' });
    } else if (user.includes('household')) {
      streamTool(res, 'remember', { fact: 'garage code is 1234', about_speaker: false });
    } else if (user.includes('search')) {
      streamTool(res, 'recall', { query: 'garage code' });
    } else if (user.includes('about the house')) {
      await streamText(res, system.includes('1234') ? 'The garage code is 1234.' : 'Nothing I can share.');
    } else if (user.includes('remember')) {
      streamTool(res, 'remember', { fact: 'favorite color is blue', about_speaker: true });
    } else if (user.includes('what do you know')) {
      await streamText(res, system.includes('favorite color is blue') ? 'You like blue.' : "I don't know yet.");
    } else if (user.includes('look')) {
      streamTool(res, 'take_photo', { question: 'what is this?' });
    } else if (user.includes('timer')) {
      streamTool(res, 'set_timer', { seconds: 60, label: 'tea' });
    } else if (user.includes('bye')) {
      await streamText(res, 'Bye for now!');
    } else if (user.includes('slow')) {
      await streamText(res, Array.from({ length: 30 }, (_, i) => `Word ${i}.`).join(' '), 40);
    } else {
      await streamText(res, 'Okay.');
    }
    if (body.stream_options?.include_usage) sse(res, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } });
    if (!res.destroyed) { res.write('data: [DONE]\n\n'); res.end(); }
  });
});

let confirmReply = null; // how the simulated robot answers confirm.request (null = never answers)
const unlocked = [];
addTool({ type: 'function', function: { name: 'unlock_door', description: 'Unlock a door.', parameters: { type: 'object', properties: { door: { type: 'string' } } } } },
  (args) => { unlocked.push(args.door); return 'Unlocked.'; },
  { level: LEVEL.confirm, confirmPrompt: (a) => `Unlock the ${a.door} door?` });

// ---------- simulated robot ----------
function robotClient(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/agent`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (data) => {
    const m = JSON.parse(data);
    if (m.type === 'confirm.request' && confirmReply) ws.send(JSON.stringify({ type: 'confirm.result', req: m.req, ...confirmReply }));
    if (m.type === 'photo.request') ws.send(JSON.stringify({ type: 'photo', req: m.req, jpeg: Buffer.from('fakejpeg').toString('base64') }));
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  return {
    ws, inbox,
    open: () => new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    waitFor(pred, ms = 3000) {
      const hit = inbox.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error('timeout waiting for message')), ms);
      });
    },
    turnMessages: (turn) => inbox.filter((m) => m.turn === turn),
  };
}

// ---------- setup ----------
let brain, robot, mem;
const db = join(tmpdir(), `jibo-brain-test-${process.pid}.db`);

before(async () => {
  await new Promise((r) => fakeLlm.listen(0, '127.0.0.1', r));
  mem = openMemory(db);
  mem.addPerson('id-alex', 'Alex', LEVEL.owner);
  mem.addPerson('id-sam', 'Sam', LEVEL.known);
  brain = await startBrain({ quietHours: null, greetAfterMs: 60_000, confirmTimeoutMs: 300, port: 0, llmUrl: `http://127.0.0.1:${fakeLlm.address().port}/v1`, llmKey: 'jibo-test-key', memoryDb: db });
  robot = robotClient(brain.port);
  await robot.open();
  robot.send({ type: 'hello', robot: 'test', version: '0', caps: [] });
});
after(async () => {
  robot.ws.close();
  await brain.close();
  mem.close();
  fakeLlm.close();
  rmSync(db, { force: true });
});

const OWNER = ['id-alex', true]; // speaker id, verified (face + voice)
async function ask(turn, text, speaker, verified = false) {
  robot.send({ type: 'utterance', turn, text, confidence: 1, speaker: speaker ?? null, verified });
  const end = await robot.waitFor((m) => m.type === 'turn.end' && m.turn === turn);
  return { says: robot.turnMessages(turn).filter((m) => m.type === 'say').map((m) => m.esml), end, all: robot.turnMessages(turn) };
}

// ---------- tests ----------
test('ESML: sentences split outside tags, markdown stripped, unknown tags removed', () => {
  const sb = new SentenceBuffer();
  const out = [...sb.push("Hi there. <anim name='a.b' nonBlocking='true'/> Next? Tail"), ...sb.flush()];
  assert.deepEqual(out, ['Hi there.', "<anim name='a.b' nonBlocking='true'/> Next?", 'Tail']);
  assert.equal(sanitize('**Bold** <b>x</b> R&D <break size="1"/> Carlton_01'), 'Bold x R and D <break size="1"/> Carlton_01');
});

test('streams speech sentence by sentence and keeps listening', async () => {
  const { says, end } = await ask('t1', 'hello Jibo');
  // a trailing animation tag has no words, and his speech service fails on those, so it is dropped
  assert.deepEqual(says, ['Hello there!', 'How are you today?',]);
  assert.equal(end.followup, true);
});

test('remembers a fact about the speaker and uses it later', async () => {
  const r1 = await ask('t2', 'remember that my favorite color is blue', ...OWNER);
  assert.deepEqual(r1.says, ['Done.']);
  assert.deepEqual((await ask('t3', 'what do you know about me', ...OWNER)).says, ['You like blue.']);
  assert.deepEqual((await ask('t4', 'what do you know about me', 'id-sam')).says, ["I don't know yet."], 'facts stay with their person');
});

test('take_photo asks the robot for a photo and answers with the vision model', async () => {
  const { says } = await ask('t5', 'look at this', ...OWNER);
  assert.ok(robot.inbox.some((m) => m.type === 'photo.request'));
  assert.deepEqual(says, ["I see a <anim cat='emoji' filter='&(cat)' layers='!(audio)' nonBlocking='true'/> cat on a couch"]);
  const visionCall = llmCalls.find((c) => !c.stream);
  assert.match(visionCall.messages[0].content[1].image_url.url, /^data:image\/jpeg;base64,/);
});

test('set_timer sends a timer action to the robot', async () => {
  await ask('t6', 'set a tea timer');
  const act = robot.inbox.find((m) => m.type === 'act' && m.action === 'timer.set');
  assert.equal(act.seconds, 60);
  assert.equal(act.label, 'tea');
});

test('a goodbye without a question ends the conversation; no tool the model could read out', async () => {
  const { says, end } = await ask('t7', 'thanks, bye');
  assert.deepEqual(says, ['Bye for now!']);
  assert.equal(end.followup, false);
  assert.ok(!JSON.stringify(llmCalls.at(-1)).includes('end_conversation'));
});

test('cancel stops a turn mid-stream', async () => {
  robot.send({ type: 'utterance', turn: 't8', text: 'tell me something slow', confidence: 1 });
  await robot.waitFor((m) => m.type === 'say' && m.turn === 't8');
  robot.send({ type: 'cancel', turn: 't8' });
  await sleep(400);
  const says = robot.turnMessages('t8').filter((m) => m.type === 'say').length;
  assert.ok(says < 10, `expected the stream to stop early, got ${says} sentences`);
  assert.ok(!robot.turnMessages('t8').some((m) => m.type === 'turn.end'));
  const r = await ask('t9', 'hello again'); // brain still works afterwards
  assert.equal(r.says[0], 'Hello there!');
});

test('HTTP: health and proactive speech', async () => {
  const health = await (await fetch(`http://127.0.0.1:${brain.port}/health`)).json();
  assert.equal(health.robot, true);
  const res = await fetch(`http://127.0.0.1:${brain.port}/say`, { method: 'POST', body: JSON.stringify({ text: 'Dinner is ready. Come eat' }) });
  assert.equal(res.status, 202);
  const { turn } = await res.json();
  await robot.waitFor((m) => m.type === 'turn.end' && m.turn === turn);
  assert.deepEqual(robot.turnMessages(turn).filter((m) => m.type === 'say').map((m) => m.esml), ['Dinner is ready.', 'Come eat']);
  assert.equal((await fetch(`http://127.0.0.1:${brain.port}/say`, { method: 'POST', body: '{}' })).status, 400);
});

// ---------- access levels ----------
const offered = () => (llmCalls.filter((c) => c.stream).at(-1).tools ?? []).map((t) => t.function.name);
const photoRequests = () => robot.inbox.filter((m) => m.type === 'photo.request').length;

test('guest: camera not offered, and refused even if the model calls it', async () => {
  const before = photoRequests();
  const { says } = await ask('a1', 'look at this'); // unknown speaker
  assert.ok(!offered().includes('take_photo') && offered().includes('set_timer'));
  assert.equal(photoRequests(), before, 'no photo taken');
  assert.match(says.join(' '), /Not allowed/);
});

test('owner who is not verified (voice only, no face) is treated as known', async () => {
  const before = photoRequests();
  await ask('a2', 'look at this', 'id-alex', false);
  assert.ok(!offered().includes('take_photo') && offered().includes('remember'));
  assert.equal(photoRequests(), before);
});

test("household facts are owner-only: not in a friend's prompt or recall", async () => {
  await ask('a3', 'remember this household thing', ...OWNER);
  assert.deepEqual((await ask('a4', 'what do you know about the house', ...OWNER)).says.map((t) => t.replace(/<[^>]*> /g, '')), ['The garage code is 1234.']);
  assert.deepEqual((await ask('a5', 'what do you know about the house', 'id-sam')).says.map((t) => t.replace(/<[^>]*> /g, '')), ['Nothing I can share.']);
  const r = await ask('a6', 'search your memory', 'id-sam');
  assert.ok(!r.says.join(' ').includes('1234'), r.says.join(' '));
  assert.deepEqual((await ask('a7', 'what do you know about the house')).says.map((t) => t.replace(/<[^>]*> /g, '')), ['Nothing I can share.'], 'guest');
});

test('conversation history is cleared when the speaker changes', async () => {
  await ask('a8', 'hello Jibo', ...OWNER);
  await ask('a9', 'hello Jibo', 'id-sam');
  const msgs = llmCalls.filter((c) => c.stream).at(-1).messages;
  assert.equal(msgs.filter((m) => m.role === 'user').length, 1);
  assert.ok(!JSON.stringify(msgs).includes('Alex:'));
});

test('owner can open a tool to guests (people.js allow)', async () => {
  mem.setToolLevel('take_photo', LEVEL.guest);
  const before = photoRequests();
  await ask('a10', 'look at this');
  assert.equal(photoRequests(), before + 1);
  mem.setToolLevel('take_photo', LEVEL.owner);
});

test('private proactive speech waits until the owner is alone with Jibo', async () => {
  const post = () => fetch(`http://127.0.0.1:${brain.port}/say`, { method: 'POST', body: JSON.stringify({ text: 'Your package arrived.', private: true }) });
  robot.send({ type: 'context', speaker: 'id-alex', verified: true, people: ['id-alex', 'id-sam'] });
  await sleep(50);
  assert.equal((await post()).status, 409);
  robot.send({ type: 'context', speaker: 'id-alex', verified: true, people: ['id-alex'] });
  await sleep(50);
  assert.equal((await post()).status, 202);
});

test('removing a person deletes what was remembered about them', () => {
  mem.addPerson('id-tmp', 'Tmp', LEVEL.known);
  mem.remember('likes jazz', 'id-tmp');
  assert.deepEqual(mem.removePerson('id-tmp'), { removed: true, facts: 1 });
  assert.equal(mem.person('id-tmp'), null);
});

// ---------- confirmation for risky tools ----------
const unlock = async (turn, ...speaker) => (await ask(turn, 'unlock the front door', ...speaker)).says.join(' ');
const confirmPrompts = () => robot.inbox.filter((m) => m.type === 'confirm.request');

test('confirm: owner asks, Jibo asks out loud (wording from code), head touch with owner in view → done', async () => {
  confirmReply = { ok: true, by: 'touch', speaker: null, verified: false, people: ['id-alex'] };
  const said = await unlock('c1', ...OWNER);
  assert.equal(confirmPrompts().at(-1).prompt, 'Unlock the front door?');
  assert.deepEqual(unlocked, ['front']);
  assert.match(said, /Unlocked/);
});

test('confirm: "no", silence/timeout, unverified voice or touch with no owner present → not done', async () => {
  const n = unlocked.length;
  for (const reply of [
    { ok: false, by: 'voice', speaker: 'id-alex', verified: true },
    null, // robot never answers → times out
    { ok: true, by: 'voice', speaker: 'id-alex', verified: false }, // voice only, face not seen
    { ok: true, by: 'voice', speaker: 'id-sam', verified: true }, // a friend saying yes
    { ok: true, by: 'touch', people: ['id-sam'] }, // touched, but only a friend in view
  ]) {
    confirmReply = reply;
    assert.match(await unlock(`c-${JSON.stringify(reply)}`, ...OWNER), /NOT done/);
  }
  assert.equal(unlocked.length, n);
});

test('confirm: a spoken yes from the verified owner → done', async () => {
  confirmReply = { ok: true, by: 'voice', speaker: 'id-alex', verified: true, people: ['id-alex'] };
  await unlock('c3', ...OWNER);
  assert.equal(unlocked.at(-1), 'front');
});

test('confirm tools are never offered to friends and never reach the confirmation step', async () => {
  const asked = confirmPrompts().length;
  confirmReply = { ok: true, by: 'touch', people: ['id-alex'] };
  const said = await unlock('c4', 'id-sam');
  assert.ok(!offered().includes('unlock_door'));
  assert.equal(confirmPrompts().length, asked);
  assert.match(said, /Not allowed/);
});

// ---------- greetings ----------
const greetings = () => robot.inbox.filter((m) => m.type === 'turn.end' && m.turn.startsWith('proactive-greet'));
const arrive = (people, arrived) => robot.send({ type: 'event', name: 'person_arrived', data: { people, arrived } });
const greetingText = (end) => robot.turnMessages(end.turn).filter((m) => m.type === 'say').map((m) => m.esml).join(' ');

test('greets a known person who walks in alone, using only their own memories, then listens', async () => {
  mem.addPerson('id-ana', 'Ana', LEVEL.owner);
  mem.remember('Ana had a dentist appointment today', 'id-ana');
  mem.remember('the safe code is 999', null); // household fact: never in a greeting
  const n = greetings().length;
  arrive(['id-ana'], ['id-ana']);
  await robot.waitFor(() => greetings().length > n);
  const end = greetings().at(-1);
  assert.equal(end.followup, true);
  assert.equal(greetingText(end), 'Welcome back, Ana! How was the dentist?');
  const sys = llmCalls.at(-1).messages[0].content;
  assert.ok(!sys.includes('999'));
});

test("her reply continues the greeting's conversation", async () => {
  await ask('g1', 'hello Jibo', 'id-ana', true);
  const msgs = llmCalls.filter((c) => c.stream).at(-1).messages;
  assert.ok(msgs.some((m) => m.role === 'assistant' && m.content.includes('How was the dentist?')));
});

test('no second greeting right after; none for strangers; general when others are around', async () => {
  const n = greetings().length;
  arrive(['id-ana'], ['id-ana']);
  arrive(['id-ana', 'id-stranger'], ['id-stranger']);
  await sleep(150);
  assert.equal(greetings().length, n);
  mem.addPerson('id-bo', 'Bo', LEVEL.known);
  mem.remember('Bo is training for a marathon', 'id-bo');
  arrive(['id-ana', 'id-bo'], ['id-bo']);
  await robot.waitFor(() => greetings().length > n);
  assert.equal(greetingText(greetings().at(-1)), 'Hi Bo!');
  assert.ok(!llmCalls.at(-1).messages[0].content.includes('marathon'), 'no personal facts with others present');
});

test('the instructions stay identical from turn to turn (so the model keeps them loaded); the time goes with the newest message', async () => {
  const last = () => llmCalls.filter((c) => c.stream).at(-1).messages;
  await ask('w1', 'hello Jibo', 'id-sam'); const a = last();
  await ask('w2', 'hello [Jibo]', 'id-sam'); const b = last();
  assert.equal(a[0].content, b[0].content);
  assert.ok(!a[0].content.includes('Current time'));
  const users = b.filter((m) => m.role === 'user');
  assert.ok(!users[0].content.includes('Current time'));
  assert.match(users.at(-1).content, /^\[Current time: [^\]]*\]\n[^[]*hello Jibo$/);
});

test('no greetings in privacy mode', async () => {
  mem.addPerson('id-kim', 'Kim', LEVEL.known);
  const n = greetings().length;
  robot.send({ type: 'context', privacy: true });
  await sleep(30);
  arrive(['id-kim'], ['id-kim']);
  await sleep(150);
  assert.equal(greetings().length, n);
  robot.send({ type: 'context', privacy: false, people: [] });
});

test('quiet hours', () => {
  const at = (h) => new Date(2026, 0, 1, h, 30);
  assert.equal(isQuiet([22, 7], at(23)), true);
  assert.equal(isQuiet([22, 7], at(6)), true);
  assert.equal(isQuiet([22, 7], at(12)), false);
  assert.equal(isQuiet([9, 17], at(10)), true);
  assert.equal(isQuiet(null, at(3)), false);
});

// ---------- follow-up only after a question ----------
test('Jibo keeps listening after an answer, unless the person was wrapping up', async () => {
  assert.equal((await ask('f1', 'tell me something')).end.followup, true); // "Okay."
  assert.equal((await ask('f3', 'Thank you.')).end.followup, false);
  assert.equal((await ask('f4', 'No, that is all')).end.followup, false);
  assert.equal((await ask('f2', 'hello Jibo')).end.followup, true); // "...How are you today? <anim/>"
  assert.equal(endsWithQuestion("Want to hear more?\" <anim cat='happy'/>"), true);
  assert.equal(endsWithQuestion('Is it? No, it is fine.'), false);
});

test('a follow-up that was the TV is dropped without a word and forgotten; a wake-word turn is never judged', async () => {
  const hear = async (turn, text, followup) => {
    robot.send({ type: 'utterance', turn, text, confidence: 1, speaker: null, verified: false, followup });
    const end = await robot.waitFor((m) => m.type === 'turn.end' && m.turn === turn);
    return { end, says: robot.turnMessages(turn).filter((m) => m.type === 'say').length };
  };
  await hear('tv0', 'tell me something', false);
  const tv = await hear('tv1', 'A weather front arrives tonight', true);
  assert.equal(tv.says, 0);
  assert.equal(tv.end.followup, false);
  assert.equal(tv.end.ignored, true);
  assert.match(llmCalls.at(-1).messages.at(-1).content, /You just said: "Okay\."/);
  assert.equal((await hear('tv2', 'another one', true)).says, 1);
  const sent = JSON.stringify(llmCalls.at(-1).messages);
  assert.ok(!sent.includes('weather front') && sent.includes('tell me something'), 'TV forgotten, conversation kept');
  assert.equal((await hear('tv3', 'Is a weather front coming?', false)).says, 1);
  assert.ok(!JSON.stringify(llmCalls.at(-1).messages).includes('NOT_FOR_ME'));
});

test('a long follow-up is judged strictly, without a name on it, and never leads to another one', async () => {
  const hear = async (turn, text, followup) => {
    robot.send({ type: 'utterance', turn, text, confidence: 1, speaker: 'id-alex', verified: true, followup });
    return (await robot.waitFor((m) => m.type === 'turn.end' && m.turn === turn)).followup;
  };
  const long = 'we have to get out of here before they come back';
  assert.equal(await hear('lg0', long, false), true, 'after "Hey Jibo", length does not matter');
  assert.equal(await hear('lg1', long, true), false);
  const sent = llmCalls.at(-1).messages.at(-1).content;
  assert.match(sent, /probably a TV/);
  assert.ok(!sent.includes('Alex: we have'));
  assert.equal(await hear('lg2', 'another one', true), true);
  assert.match(llmCalls.at(-1).messages.at(-1).content, /Usually it's the person/);
});

// ---------- usage ----------
test("every model call uses Jibo's own key and is logged per kind, without any text", async () => {
  await ask('u1', 'hello', ...OWNER);
  await ask('u2', 'look at this', ...OWNER);
  assert.ok(llmKeys.length && llmKeys.every((k) => k === 'Bearer jibo-test-key'));
  const rows = mem.usageReport(1);
  const turn = rows.find((r) => r.kind === 'turn'), vision = rows.find((r) => r.kind === 'vision');
  assert.ok(turn.calls >= 2 && turn.prompt_tokens === turn.calls * 100 && turn.completion_tokens === turn.calls * 10);
  assert.equal(vision.prompt_tokens, 300 * vision.calls);
  assert.deepEqual(Object.keys(rows[0]), ['day', 'kind', 'model', 'calls', 'prompt_tokens', 'completion_tokens', 'avg_ms']);
});

test('refuses cloud-routed or "auto" models', () => {
  for (const model of ['glm-5.2:cloud', 'auto']) assert.throws(() => startBrain({ port: 0, model, memoryDb: db }), /not local-only/);
});

test('privacy: audio is accepted only while the robot reports privacy off', async () => {
  const b = await startBrain({ port: 0, memoryDb: ':memory:', sttUrl: 'http://127.0.0.1:9/v1', greetings: false });
  const listen = () => new Promise((ok) => { const w = new WebSocket(`ws://127.0.0.1:${b.port}/v1/listen`); w.on('open', () => ok(w)); w.on('error', () => ok(null)); });
  assert.equal(await listen(), null, 'no robot');
  const r = new WebSocket(`ws://127.0.0.1:${b.port}/agent`);
  await new Promise((ok) => r.on('open', ok));
  const tell = async (m) => { r.send(JSON.stringify(m)); await sleep(30); };
  assert.equal(await listen(), null, 'privacy unknown');
  await tell({ type: 'context', privacy: false });
  const w = await listen();
  assert.ok(w, 'privacy off');
  const closed = new Promise((ok) => w.on('close', ok));
  await tell({ type: 'event', name: 'privacy_on' });
  await closed; // a turn in progress is cut
  assert.equal(await listen(), null, 'privacy on');
  r.close();
  await b.close();
});

// ---------- reminders ----------
const iso = (ms) => { const d = new Date(ms); return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

test('reminder tools: saved per person, times checked, guests refused, list and cancel only your own', async () => {
  const memory = openMemory(':memory:');
  const as = (id, level) => (name, args = {}) => runTool(name, args, { memory, who: { id, name: id, level }, link: {} });
  const alex = as('a', LEVEL.known), sam = as('s', LEVEL.known), guest = as(null, LEVEL.guest);
  assert.match(await alex('set_reminder', { text: 'call <b>Sam</b>', in_minutes: 20 }), /^Saved for /);
  const [r] = memory.reminders('a');
  assert.equal(r.text, 'call Sam');
  assert.ok(Math.abs(r.due - Date.now() - 20 * 60_000) < 1000);
  const day = Date.now() + 86_400_000;
  assert.match(await alex('set_reminder', { text: 'trash', at: `${iso(day)}:00Z`, repeat: 'weekly' }), /weekly/);
  assert.equal(memory.reminders('a')[1].due, Math.floor(day / 60_000) * 60_000, 'always local time, even if the model adds a zone');
  for (const bad of [{ text: 'x' }, { text: '', in_minutes: 5 }, { text: 'x', at: '2099-01-01' }, { text: 'x', at: 'tomorrow' }, { text: 'x', at: iso(Date.now() - 3_600_000) }]) assert.match(await alex('set_reminder', bad), /^NOT saved/);
  assert.match(await guest('set_reminder', { text: 'x', in_minutes: 5 }), /^NOT saved.*recognize/);
  assert.equal(await sam('list_reminders'), 'No reminders.');
  assert.match(await sam('cancel_reminder', { number: r.id }), /^NOT cancelled/);
  assert.match(await alex('list_reminders'), /call Sam.*\n.*trash.*weekly/);
  assert.equal(await alex('cancel_reminder', { number: r.id }), 'Cancelled.');
  memory.addPerson('a', 'Alex', LEVEL.known); memory.removePerson('a');
  assert.equal(memory.reminders('a').length, 0);
  memory.close();
});

test('repeating reminders: same clock time, weekdays skip the weekend, missed ones are skipped', () => {
  const at = (...a) => new Date(2026, ...a).getTime();
  assert.equal(nextDue(at(9, 30, 8), 'weekdays', at(9, 30, 8)), at(10, 2, 8)); // Fri -> Mon, across the clock change
  assert.equal(nextDue(at(0, 1, 8), 'daily', at(0, 4, 9)), at(0, 5, 8));
  assert.equal(nextDue(at(0, 1, 8), 'weekly', at(0, 1, 8)), at(0, 8, 8));
});

test('a due reminder is said once, waits while he is busy or private, repeats if they were away, and hides details from others', async () => {
  const file = join(tmpdir(), `jibo-remind-test-${process.pid}.db`), m = openMemory(file);
  m.addPerson('a', 'Alex', LEVEL.owner); m.addPerson('s', 'Sam', LEVEL.known);
  const b = await startBrain({ port: 0, memoryDb: file, greetings: false, remindEveryMs: 10, missedMs: 80 });
  const r = robotClient(b.port); await r.open();
  let ok = false; const got = [];
  r.ws.on('message', (d) => { const x = JSON.parse(d); if (x.type === 'reminder') { got.push(x); r.send({ type: 'result', req: x.req, ok }); } });
  const see = (people, privacy = false) => r.send({ type: 'context', privacy, people });
  const said = () => m.reminders('a')[0]?.said;

  m.addReminder('a', 'call Sam.', Date.now() - 1000);
  await sleep(40); assert.equal(got.length, 0, 'privacy not known yet');
  see([], true); await sleep(40); assert.equal(got.length, 0, 'privacy on');
  see([]); await r.waitFor((x) => x.type === 'reminder');
  assert.ok(!said(), 'he was busy: kept');
  ok = true; await sleep(50);
  const n = got.length;
  assert.match(got.at(-1).esml, /Alex, here's your reminder: call Sam\.$/);
  assert.ok(said(), 'nobody in view: kept until they are');
  see(['a', 's']); await sleep(120); assert.equal(got.length, n, 'not while others are there');
  see(['a']); await sleep(120);
  assert.equal(got.length, n + 1); assert.equal(m.reminders('a').length, 0, 'delivered, so gone');

  see(['a', 's']); await sleep(30);
  m.addReminder('a', 'pick up the ring', Date.now() - 3 * 3_600_000); await sleep(50);
  assert.equal(got.length, n + 2);
  assert.ok(!JSON.stringify(got.at(-1)).includes('ring'));
  see(['a']); await sleep(120);
  assert.match(got.at(-1).esml, /you had a reminder for .*[AP]M: pick up the ring\.$/);

  m.addReminder('a', 'stretch', Date.now() - 1000, 'daily'); await sleep(50);
  assert.match(got.at(-1).esml, /stretch/);
  assert.ok(m.reminders('a')[0].due > Date.now() + 80_000_000);
  r.ws.close(); await b.close(); m.close(); rmSync(file, { force: true });
});
