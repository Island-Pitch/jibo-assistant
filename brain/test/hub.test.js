import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { createHub, Endpointer, VAD } from '../hub.js';

const tone = (ms, amp) => { const n = VAD.rate * ms / 1000, b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin(i / 5)), i * 2); return b; };
const utterance = () => Buffer.concat([tone(300, 0), tone(1000, 4000), tone(VAD.silenceMs + 300, 0)]);

test('endpointer: speech start, then end after silence; timeout with no speech', () => {
  const ep = new Endpointer(), audio = utterance(), evs = [];
  for (let i = 0; i < audio.length; i += 1600) { const e = ep.push(audio.subarray(i, i + 1600)); if (e) evs.push(e); }
  assert.deepEqual(evs, ['sos', 'eos']);
  assert.equal(new Endpointer().push(tone(VAD.sosTimeoutMs + 100, 0)), 'sos_timeout');
});

test('endpointer: ends speech against a noisy floor (Jibo boosts his mic)', () => {
  const ep = new Endpointer(), evs = [];
  const audio = Buffer.concat([tone(300, 1100), tone(1000, 9000), tone(VAD.silenceMs + 300, 1300)]);
  for (let i = 0; i < audio.length; i += 1600) { const e = ep.push(audio.subarray(i, i + 1600)); if (e) evs.push(e); }
  assert.deepEqual(evs, ['sos', 'eos']);
});

test('endpointer: speech over steady background noise ends soon after it (levels taken from a real stuck turn)', () => {
  const ep = new Endpointer(), evs = [];
  const trace = [526,561,1531,1625,9173,10812,6479,8062,6982,10903,11818,5555,9080,4245,7311,6586,5643,3624,3594,4290,2595,3719,2147,1832,2617,2327,2660,2142,2466,1957,1937,2569,1495,1325,2288,1817,1564,2288,1272,2096,2255,2694];
  for (const level of trace) { const e = ep.push(tone(100, level)); if (e) evs.push(e); if (e === 'eos') break; }
  assert.deepEqual(evs, ['sos', 'eos']);
});

test('a quiet room is not speech; a short far-away answer is (levels from real captures)', () => {
  const words = (trace) => { const ep = new Endpointer(); for (const l of trace) ep.push(tone(90, l * Math.SQRT2)); return ep.words; };
  assert.equal(words([585,481,549,515,547,679,577,566,499,480,584,561,490,555,447,441,450,543,496,582,417,400,443,413,447,418,401,406,489,398]), false); // Whisper heard "Thank you"
  assert.equal(words([581,556,488,500,612,474,522,531,624,633,678,689,704,652,703,1196,729,721,668,580,504,525,525,440,626,682]), false);
  assert.equal(words([577,1637,4235,5304,4344,1222,897,717,564,656,763,974,853,628,482]), true); // one word
  assert.equal(words([792,288,321,344,338,372,5981,7420,3867,3167,452,329,379,349,350,347]), true);
});

test('listen socket: LISTEN + audio → SOS, EOS, LISTEN with transcript; token request answered', async () => {
  let heard;
  const hub = createHub({ transcribe: async (pcm) => { heard = pcm.length; return ' hello jibo '; }, log() {} });
  const server = http.createServer((req, res) => hub.handleHttp(req, res) || res.end());
  server.on('upgrade', hub.handleUpgrade);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const tok = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: { 'x-amz-target': 'Account_20160715.CreateHubToken' }, body: '{}' }).then((r) => r.json());
  assert.equal(tok.token, 'local-hub');

  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/listen`);
  const got = [];
  const done = new Promise((r) => ws.on('message', (d) => { const m = JSON.parse(d); got.push(m.type); if (m.type === 'LISTEN') r(m); }));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'LISTEN', msgID: 'x', ts: 0, transID: 'tid-1', data: { mode: '', lang: 'en-US', hotphrase: true } }));
  const audio = utterance();
  for (let i = 0; i < audio.length; i += 1600) ws.send(audio.subarray(i, i + 1600));
  const res = await done;
  assert.deepEqual(got, ['SOS', 'EOS', 'LISTEN']);
  assert.equal(res.data.asr.text, 'hello jibo');
  assert.equal(res.final, true);
  assert.equal(res.transID, 'tid-1');
  assert.ok(heard > 0);
  ws.close(); server.close();
});

test('a follow-up that never pauses is a TV: dropped at the limit; a wake-word turn is kept', async (ctx) => {
  const save = VAD.followupMs; VAD.followupMs = 600; ctx.after(() => { VAD.followupMs = save; });
  let calls = 0;
  const hub = createHub({ transcribe: async () => { calls++; return 'words'; }, log() {} });
  const server = http.createServer(); server.on('upgrade', hub.handleUpgrade);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const hear = async (hotphrase) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/v1/listen`);
    await new Promise((r) => ws.on('open', r));
    const done = new Promise((r) => ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'LISTEN') r(m); }));
    ws.send(JSON.stringify({ type: 'LISTEN', data: { mode: '', hotphrase } }));
    ws.send(tone(100, 100));
    const feed = setInterval(() => ws.send(tone(100, 4000)), 100);
    if (hotphrase) setTimeout(() => clearInterval(feed), 1200);
    const m = await done; clearInterval(feed); ws.close();
    return m.data.asr;
  };
  const tv = await hear(false);
  assert.equal(tv.text, ''); assert.equal(tv.annotation, 'SOS_TIMEOUT'); assert.equal(calls, 0);
  assert.equal((await hear(true)).text, 'words');
  server.close();
});
