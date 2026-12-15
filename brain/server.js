// Jibo brain: one robot connects over ws://127.0.0.1:8020/agent (through the SSH tunnel).
// Protocol: PROTOCOL.md. Everything binds to localhost.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { streamChat, chat } from './llm.js';
import { SentenceBuffer, endsWithQuestion, sanitize } from './esml.js';
import { script, show, danceFor, SHOW_NAMES, pictureFor, hasPicture, addPicture } from './expressions.js';
import { openMemory, LEVEL, LEVEL_NAME } from './memory.js';
import { toolsFor, runTool, nextDue } from './tools.js';
import { createHub, HUB_PATHS } from './hub.js';

const WRAP_UP = /^\W*(ok(ay)?\W+)?(no\b|nope|thanks|thank you|(good)?bye|good night|never ?mind|that'?s (all|it)|i'?m (good|done))/i;
const NOT_MINE = 'NOT_FOR_ME', LONG = 8; // words
const env = process.env;
export const defaults = {
  host: '127.0.0.1',
  port: Number(env.BRAIN_PORT ?? 8020),
  llmUrl: env.LLM_URL ?? 'http://127.0.0.1:11434/v1', // any local OpenAI-compatible server; this is Ollama's address
  llmKey: env.LLM_API_KEY ?? '', // only if your model server asks for one
  model: env.LLM_MODEL ?? 'gemma-4-26B-A4B-it-GGUF',
  visionModel: env.VISION_MODEL ?? env.LLM_MODEL ?? 'gemma-4-26B-A4B-it-GGUF',
  sttUrl: env.STT_URL ?? '', // OpenAI-compatible, e.g. http://127.0.0.1:8000/v1 ; empty = on-board STT only
  sttModel: env.STT_MODEL ?? 'whisper-1',
  memoryDb: env.MEMORY_DB ?? './memory.db',
  persona: env.PERSONA ?? fileURLToPath(new URL('./persona.md', import.meta.url)),
  historyIdleMs: 10 * 60_000, // forget the conversation thread after 10 idle minutes
  remindEveryMs: 5000, // how often to look for due reminders
  missedMs: 2 * 60_000, // a reminder said to an empty room is said again when the person is in view, not sooner than this
  maxToolRounds: 5,
  confirmTimeoutMs: 30_000, // includes Jibo finishing what he was saying
  maxAudioBytes: 30 * 16000 * 2, // 30 s of 16 kHz s16le
  // Greetings: Jibo starts a conversation when someone he knows walks in after being away.
  greetings: env.GREETINGS !== 'off',
  greetAfterMs: Number(env.GREET_AFTER_MIN ?? 120) * 60_000, // away at least this long
  quietHours: parseHours(env.GREET_QUIET_HOURS ?? '22-7'),   // no greetings in this window (box local time); '' = none
};

function parseHours(v) { const m = /^(\d{1,2})-(\d{1,2})$/.exec(v); return m ? [Number(m[1]), Number(m[2])] : null; }
export function isQuiet(hours, date) {
  if (!hours) return false;
  const [s, e] = hours, h = date.getHours();
  return s <= e ? h >= s && h < e : h >= s || h < e;
}

const log = (...a) => console.log(new Date().toISOString(), ...a);

export function startBrain(opts = {}) {
  const cfg = { ...defaults, ...opts };
  const persona = readFileSync(cfg.persona, 'utf8').replace('{{SHOWS}}', SHOW_NAMES.join(', '));
  // Everything Jibo hears stays on the box: never a cloud-routed model, never a router's "auto" (it may pick one).
  for (const m of [cfg.model, cfg.visionModel]) if (/:cloud$|^auto$/i.test(m)) throw new Error(`refusing model "${m}": not local-only`);
  const memory = openMemory(cfg.memoryDb);
  const llm = (kind, model) => ({ url: cfg.llmUrl, key: cfg.llmKey, model, onUsage: (u, ms) => memory.logUsage(kind, model, u, ms) });

  let robot = null;          // current WebSocket
  let context = {};          // latest robot context packet
  let events = [];           // recent robot events, for the prompt
  let history = [];          // conversation thread
  let lastSaid = '';         // end of his last answer
  let lastSpeaker;           // history is cleared when the speaker changes
  const unenrolled = new Set();
  const lastSeen = new Map(); // person id -> last time Jibo saw them
  let lastActivity = 0;
  let active = null;         // { turn, ac }
  let audio = null;          // { turn, speaker, chunks, bytes }
  let reqSeq = 0;
  const pending = new Map(); // req -> resolve

  const link = {
    send(msg) {
      if (robot?.readyState === 1) robot.send(JSON.stringify(msg));
    },
    request(msg, timeoutMs) {
      const req = `r${++reqSeq}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => { pending.delete(req); resolve({ error: 'timeout' }); }, timeoutMs);
        pending.set(req, (reply) => { clearTimeout(timer); pending.delete(req); resolve(reply); });
        link.send({ ...msg, req });
      });
    },
  };

  function abortActive() {
    if (active) { active.ac.abort(); active = null; }
  }

  // Who is speaking and what they may do. Unknown or unsure = guest; owner needs Jibo's face+voice check.
  function resolve(speaker, verified) {
    const p = memory.person(speaker);
    if (speaker && !p && !unenrolled.has(speaker)) {
      unenrolled.add(speaker);
      log(`unenrolled person id ${speaker} (add with: node people.js add ${speaker} <name> <guest|known|owner>)`);
    }
    if (!p) return { id: null, name: null, level: LEVEL.guest };
    return { id: p.id, name: p.name, level: p.level >= LEVEL.owner && !verified ? LEVEL.known : p.level };
  }

  // The model keeps the last prompt loaded and only rereads from the first change (1.4 s -> 0.35 s to start answering),
  // so this part stays the same from turn to turn; whatever changes goes in senses().
  function systemPrompt(who) {
    const owner = who.level >= LEVEL.owner;
    const lines = [persona.trim(), '',
      who.name ? `Speaking with: ${who.name} (access: ${LEVEL_NAME[who.level]})` : 'Speaking with: someone you do not recognize (access: guest)'];
    if (!owner) lines.push("Never share or guess information about the household or other people. If asked for something your tools don't allow, say only the owner can do that.");
    const facts = memory.about(who.id, owner);
    if (facts.length) lines.push('', 'Things you remember:', ...facts.map((f) => `- ${f.text}${f.person ? ` (about ${memory.person(f.person)?.name ?? 'someone'})` : ''}`));
    return lines.join('\n');
  }

  // What Jibo senses right now, put in front of the newest message only.
  function senses(who) {
    const c = context;
    const owner = who.level >= LEVEL.owner;
    const lines = [`Current time: ${new Date().toString()}`];
    const names = (c.people ?? []).map((id) => memory.person(id)?.name).filter(Boolean);
    if (owner && names.length) lines.push(`People Jibo can see: ${names.join(', ')}`);
    if (c.room) lines.push(`Room: light ${c.room.light ?? '?'}, noise ${c.room.noise ?? '?'}, activity ${c.room.activity ?? '?'}`);
    if (c.battery && c.battery.plugged === false) lines.push(`Jibo is on his OLD battery (${c.battery.level == null ? '?' : Math.round(c.battery.level * 100)}%): no dances or big movements; if it comes up, suggest plugging him in.`);
    if (c.held) lines.push('Jibo is being held or tilted.');
    if (c.night) lines.push("It's dark in the room (night mode): keep replies extra short and calm, no dances.");
    const recent = events.filter((e) => Date.now() - e.ts < 10 * 60_000);
    if (recent.length) lines.push(`Recent events: ${recent.map((e) => e.name + (e.data?.name ? ` (${e.data.name})` : '')).join(', ')}`);
    return `[${lines.join('. ')}]\n`;
  }

  // "Hey Jibo" was just heard: load the instructions into the model while the person is still talking.
  async function warm() {
    const who = resolve(context.speaker, context.verified);
    const tools = toolsFor(memory, who.level);
    const thread = Date.now() - lastActivity > cfg.historyIdleMs || who.id !== lastSpeaker ? [] : history;
    const messages = [{ role: 'system', content: systemPrompt(who) }, ...thread, { role: 'user', content: '.' }];
    for await (const _ of streamChat({ ...llm('warm', cfg.model), messages, tools: tools.length ? tools : undefined, signal: AbortSignal.timeout(5000) })) break; // first word = loaded
  }

  const plain = (s) => (s ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(-300);
  function trimHistory() {
    history = history.slice(-24);
    while (history.length && history[0].role !== 'user') history.shift();
  }

  function vision(question, jpeg, signal) {
    return chat({
      ...llm('vision', cfg.visionModel), signal,
      messages: [{ role: 'user', content: [
        { type: 'text', text: `You are the eyes of a home robot. Answer briefly and concretely: ${question}` },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg}` } },
      ] }],
    });
  }

// Sends one turn's sentences and performances to the robot, in order.
  function voiceFor(turn, signal, topic = null) { // topic: picture for what the person asked about
    let seq = 0;
    const v = { last: '' }, t0 = Date.now();
    v.say = (esml) => {
      if (signal?.aborted) return;
      if (!seq) log('first words', turn, `${Date.now() - t0}ms`);
      const parts = script(esml);
      if (parts.some((p) => typeof p === 'object' || hasPicture(p))) topic = null; // he's already showing something
      for (let p of parts) {
        if (typeof p === 'string') { if (topic) { p = addPicture(p, topic); topic = null; } if (p.replace(/<[^>]*>/g, '').trim()) v.last = p; link.send({ type: 'say', turn, seq: seq++, esml: p }); continue; }
        link.send({ type: 'act', action: 'anim', ...p });
      }
    };
    return v;
  }

    async function runTurn(turn, text, sp, signal) {
    const who = resolve(sp.speaker, sp.verified);
    const before = [[...history], lastSpeaker];
    // They answer right after a reminder: they heard it, so don't repeat it when they come into view.
    if (who.id) for (const r of memory.reminders(who.id)) if (r.said && Date.now() - r.said < cfg.missedMs && lastSaid.includes(r.text.replace(/[.!]+$/, ''))) memory.dropReminder(r.id, who.id);
    if (Date.now() - lastActivity > cfg.historyIdleMs || who.id !== lastSpeaker) history = [];
    lastActivity = Date.now();
    lastSpeaker = who.id;
    text = text.replace(/[[\]]/g, ''); // brackets mark what Jibo senses
    const asked = { role: 'user', content: who.name ? `${who.name}: ${text}` : text };
    history.push(asked);
    // Heard without "Hey Jibo": the model decides whether it was meant for him, in the same call, so it costs no time.
    // People answer him in a few words; a long passage is usually the TV, so then it has to be clearly addressed to him.
    const long = text.split(/\s+/).length > LONG;
    const now = senses(who) + (!sp.followup ? '' : `[You just said: "${lastSaid}" The next words were heard right after that, without "Hey Jibo". ` + (!long
      ? 'Usually it\'s the person you\'re talking with: a reaction, a question, a new request, or a short reply like "yes", "another one" or "why?". Answer those normally, even if they\'re vague. But if it sounds like a TV (news, ads, sports, a show\'s dialogue) or like people talking to each other about their own things,'
      : 'They are many words for a reply to you, so it is probably a TV in the room: a show\'s dialogue, several voices, a story, an interview, a presenter. Questions in it are characters asking each other, not you. Only if one person is clearly asking you, the robot, for something or replying to what you just said, answer normally. Otherwise')
      + ` answer with only ${NOT_MINE}]\n`);
    const dance = danceFor(text);
    if (dance && !context.night && context.battery?.plugged !== false) { // a plain request: just dance, no model, no talking first
      link.send({ type: 'act', action: 'anim', ...show(dance) });
      link.send({ type: 'turn.end', turn, followup: false });
      history.push({ role: 'assistant', content: `<show name='${dance}'/>` });
      return log('dance', dance);
    }
    const tools = toolsFor(memory, who.level);
    const voice = voiceFor(turn, signal, pictureFor(text));
    const { say } = voice, mine = (s) => !s.includes(NOT_MINE);

    for (let round = 0; round < cfg.maxToolRounds; round++) {
      const messages = [{ role: 'system', content: systemPrompt(who) }, ...history.map((m) => (m === asked ? { ...m, content: now + (sp.followup ? text : m.content) } : m))];
      const sentences = new SentenceBuffer();
      let final;
      for await (const part of streamChat({ ...llm('turn', cfg.model), messages, tools: tools.length ? tools : undefined, signal })) {
        if (part.done) final = part; // carries the full text; don't speak it again
        else sentences.push(part.content).filter(mine).forEach(say);
      }
      if (sp.followup && !mine(final.content ?? '')) {
        [history, lastSpeaker] = before; // as if he never heard it
        log('not for him', turn);
        return link.send({ type: 'turn.end', turn, followup: false, ignored: true });
      }
      sentences.flush().forEach(say);

      const msg = { role: 'assistant', content: final.content };
      if (final.toolCalls.length) {
        msg.tool_calls = final.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } }));
      }
      history.push(msg);
      if (!final.toolCalls.length) break;

      for (const c of final.toolCalls) {
        let args = {};
        try { args = JSON.parse(c.args || '{}'); } catch { /* model sent bad JSON: run with no args */ }
        log('tool', c.name); // never the arguments: they can hold what the person said
        const out = await runTool(c.name, args, {
          link, memory, who, turn, confirmTimeoutMs: cfg.confirmTimeoutMs, vision: (q, jpeg) => vision(q, jpeg, signal),
        });
        signal.throwIfAborted();
        history.push({ role: 'tool', tool_call_id: c.id, content: String(out) });
      }
    }
    // Keep listening for a moment ("tell me another one"), unless they were wrapping up. Silence ends it without a word.
    // After a long follow-up he needs "Hey Jibo" again: if it was the TV after all, one wrong answer can't become a loop.
    link.send({ type: 'turn.end', turn, followup: !(sp.followup && long) && (!WRAP_UP.test(text) || endsWithQuestion(voice.last)) });
    lastSaid = plain(history.findLast((m) => m.role === 'assistant')?.content);
    trimHistory();
  }

  // ---------- greetings ----------
  // Only enrolled people (known or owner), only after an absence, never during a conversation, privacy or quiet hours.
  // A face alone never unlocks owner data: greetings use only the person's OWN facts, and none if anyone else is there.
  function maybeGreet(data = {}) {
    const now = Date.now();
    const present = data.people ?? [];
    const due = (data.arrived ?? []).map((id) => memory.person(id))
      .filter((p) => p && p.level >= LEVEL.known && now - (lastSeen.get(p.id) ?? 0) >= cfg.greetAfterMs);
    for (const id of present) lastSeen.set(id, now);
    if (!cfg.greetings || !due.length || active || context.privacy || isQuiet(cfg.quietHours, new Date())) return;
    const turn = `proactive-greet-${now.toString(36)}`;
    const ac = new AbortController();
    active = { turn, ac };
    log('greeting', due.map((p) => p.name).join(', '));
    greet(turn, due, present.length === 1, ac.signal)
      .catch((err) => { if (!ac.signal.aborted) log('greet error', err.message); })
      .finally(() => { if (active?.turn === turn) active = null; });
  }

  async function greet(turn, people, alone, signal) {
    const names = people.map((p) => p.name).join(' and ');
    const lines = [persona.trim(), '', `Current time: ${new Date().toString()}`,
      `${names} just came into the room after being away. Start the conversation: greet them by name in one short, warm sentence, optionally with one light question. Mention only facts listed below.`];
    const facts = alone && people.length === 1 ? memory.about(people[0].id, false, 5) : [];
    if (facts.length) lines.push('', `Things you remember about ${names}:`, ...facts.map((f) => `- ${f.text}`));
    if (!alone) lines.push('Other people are around, so keep it general: no personal details.');
    const messages = [{ role: 'system', content: lines.join('\n') }, { role: 'user', content: `(${names} walked in)` }];
    const sb = new SentenceBuffer();
    let text = '';
    const voice = voiceFor(turn, signal);
    const { say } = voice;
    for await (const part of streamChat({ ...llm('greet', cfg.model), messages, signal })) {
      if (part.done) text = part.content; else sb.push(part.content).forEach(say);
    }
    sb.flush().forEach(say);
    if (signal.aborted) return;
    link.send({ type: 'turn.end', turn, followup: endsWithQuestion(voice.last) });
    // their reply continues this conversation (history is cleared anyway if someone else answers)
    history = [messages[1], { role: 'assistant', content: text }];
    lastSaid = plain(text);
    lastSpeaker = alone && people.length === 1 ? people[0].id : undefined;
    lastActivity = Date.now();
  }

  // ---------- reminders ----------
  // Asked for, so quiet hours don't apply; but never in privacy mode, and never the details while others are in view.
  // The robot answers whether it could say it, so nothing is lost when he's busy or offline: it just comes a bit later.
  let reminding = false;
  async function remind() {
    if (reminding || active || robot?.readyState !== 1 || context.privacy !== false) return;
    const now = Date.now(), seen = context.people ?? [];
    const others = (r) => seen.some((id) => id !== r.person);
    const r = memory.dueReminders(now).find((x) => !x.said || (seen.includes(x.person) && !others(x) && now - x.said > cfg.missedMs));
    if (!r) return;
    const name = memory.person(r.person)?.name ?? 'Hey', due = new Date(r.due), hide = others(r);
    const time = due.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const day = due.toDateString() === new Date(now).toDateString() ? '' : `${due.toLocaleDateString('en-US', { weekday: 'long' })} at `;
    const words = hide ? `${name}, I have a reminder for you. Ask me what it is.`
      : `${name}, ${now - r.due > 120_000 ? `you had a reminder for ${day}${time}` : "here's your reminder"}: ${r.text.replace(/[.!]+$/, '')}.`;
    reminding = true;
    const { ok } = await link.request({ type: 'reminder', esml: `<anim cat='happy' nonBlocking='true'/> ${sanitize(words)}`, title: hide ? 'Reminder' : `Reminder · ${day}${time}`, body: hide ? `For ${name}` : r.text }, 5000)
      .finally(() => { reminding = false; });
    if (!ok) return; // busy: next round
    log('reminder said', r.id); // never the words
    if (r.repeat) memory.moveReminder(r.id, nextDue(r.due, r.repeat));
    else if (!hide && (seen.includes(r.person) || now - (lastSeen.get(r.person) ?? 0) < 5 * 60_000)) memory.dropReminder(r.id, r.person);
    else memory.reminderSaid(r.id, now);
    // so "remind me again in ten minutes" makes sense
    if (hide) return;
    if (lastSpeaker !== r.person || now - lastActivity > cfg.historyIdleMs) history = [];
    history.push({ role: 'user', content: '(a reminder came up)' }, { role: 'assistant', content: words });
    lastSpeaker = r.person; lastActivity = now; lastSaid = words;
  }
  const remindTimer = setInterval(() => remind().catch((e) => log('reminder error', e.message)), cfg.remindEveryMs);

  function startTurn(turn, text, sp) {
    abortActive();
    const ac = new AbortController();
    active = { turn, ac };
    log('turn', turn, sp.speaker ?? '-', sp.verified ? 'verified' : '', `words=${String(text).split(/\s+/).filter(Boolean).length}`); // never the words themselves
    runTurn(turn, text, sp, ac.signal)
      .catch((err) => {
        if (ac.signal.aborted) return;
        log('turn error', turn, err.message);
        link.send({ type: 'say', turn, seq: 999, esml: "Sorry, my thoughts got tangled. Could you say that again?" });
        link.send({ type: 'turn.end', turn, followup: true });
      })
      .finally(() => { if (active?.turn === turn) active = null; });
  }

  async function transcribe(pcm, rate) {
    const wav = Buffer.alloc(44);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + pcm.length, 4); wav.write('WAVE', 8);
    wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(pcm.length, 40);
    const form = new FormData();
    form.append('file', new Blob([wav, pcm], { type: 'audio/wav' }), 'utterance.wav');
    form.append('model', cfg.sttModel);
    const res = await fetch(`${cfg.sttUrl}/audio/transcriptions`, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`STT HTTP ${res.status}`);
    return ((await res.json()).text ?? '').trim();
  }

  async function finishAudio(msg) {
    const a = audio;
    audio = null;
    if (!a || a.turn !== msg.turn) return;
    if (!cfg.sttUrl) {
      link.send({ type: 'say', turn: a.turn, seq: 0, esml: "I can't understand recorded speech yet. My speech service isn't set up." });
      return link.send({ type: 'turn.end', turn: a.turn, followup: false });
    }
    try {
      const text = await transcribe(Buffer.concat(a.chunks), a.rate);
      link.send({ type: 'transcript', turn: a.turn, text });
      if (text) startTurn(a.turn, text, a.sp);
      else link.send({ type: 'turn.end', turn: a.turn, followup: false });
    } catch (err) {
      log('stt error', err.message);
      link.send({ type: 'say', turn: a.turn, seq: 0, esml: "Sorry, I didn't catch that." });
      link.send({ type: 'turn.end', turn: a.turn, followup: true });
    }
  }

  const speakerOf = (msg) => (msg.speaker !== undefined
    ? { speaker: msg.speaker, verified: !!msg.verified, followup: !!msg.followup }
    : { speaker: context.speaker ?? null, verified: !!context.verified });

  function onMessage(msg) {
    switch (msg.type) {
      case 'hello': log('robot hello', msg.robot, msg.version, (msg.caps ?? []).join(',')); break;
      case 'context':
        context = msg;
        for (const id of msg.people ?? []) lastSeen.set(id, Date.now());
        break;
      case 'utterance': if (msg.text?.trim()) startTurn(msg.turn, msg.text.trim(), speakerOf(msg)); break;
      case 'audio.start': abortActive(); audio = { turn: msg.turn, sp: speakerOf(msg), rate: msg.rate ?? 16000, chunks: [], bytes: 0 }; break;
      case 'audio.end': finishAudio(msg); break;
      case 'cancel': if (active?.turn === msg.turn) { log('cancel', msg.turn); abortActive(); } break;
      case 'event':
        events = [...events.slice(-9), { name: msg.name, data: msg.data, ts: Date.now() }];
        if (msg.name === 'privacy_on') { context = { privacy: true }; abortActive(); audio = null; hub.drop(); }
        if (msg.name === 'person_arrived') maybeGreet(msg.data);
        break;
      case 'result': case 'photo': case 'confirm.result': pending.get(msg.req)?.(msg); break;
      case 'pong': break;
      default: log('ignored message type', msg.type);
    }
  }

  // HTTP: health + proactive speech for local integrations (cron, home automations). Localhost only.
  // Jibo's own listening service streams utterances here (hub.js); needs STT.
  const hub = createHub({ transcribe, log });
  const server = http.createServer((req, res) => {
    if (cfg.sttUrl && hub.handleHttp(req, res)) return;
    const reply = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && req.url === '/health') return reply(200, { ok: true, robot: robot?.readyState === 1, model: cfg.model });
    if (req.method === 'POST' && req.url === '/say') {
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > 10_000) req.destroy(); });
      req.on('end', () => {
        let text, priv;
        try { ({ text, private: priv } = JSON.parse(body)); text = String(text ?? '').trim(); } catch { return reply(400, { error: 'invalid JSON' }); }
        if (!text) return reply(400, { error: 'text required' });
        if (robot?.readyState !== 1) return reply(503, { error: 'robot not connected' });
        // private: only when Jibo sees owners and nobody else (caller retries later on 409)
        const seen = context.people ?? [];
        if (priv && !(seen.length && seen.every((id) => memory.person(id)?.level >= LEVEL.owner)))
          return reply(409, { error: 'owner not alone with Jibo; try later' });
        const turn = `proactive-${Date.now().toString(36)}`;
        const sb = new SentenceBuffer();
        [...sb.push(text), ...sb.flush()].forEach(voiceFor(turn).say);
        link.send({ type: 'turn.end', turn, followup: false });
        reply(202, { turn });
      });
      return;
    }
    reply(404, { error: 'not found' });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const path = req.url.split('?')[0];
    if (path === '/agent') wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    else if (cfg.sttUrl && HUB_PATHS.has(path)) {
      // Second lock for privacy mode: take audio only while the robot says, right now, that privacy is off.
      if (robot?.readyState === 1 && context.privacy === false) {
        hub.handleUpgrade(req, socket, head);
        if (!active) warm().catch((e) => log('warm', e.message));
      }
      else { log('listen refused: privacy mode or robot not connected'); socket.destroy(); }
    }
    else { log('upgrade refused', req.url.slice(0, 80)); socket.destroy(); }
  });
  wss.on('connection', (ws) => {
    if (robot) robot.close(4000, 'replaced by new connection');
    robot = ws;
    context = {}; // unknown until this connection reports it
    log('robot connected');
    let alive = true;
    ws.on('pong', () => { alive = true; });
    const beat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
      link.send({ type: 'ping' }); // lets the robot's browser-side WebSocket detect a dead link too
    }, 10_000);
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (audio && audio.bytes + data.length <= cfg.maxAudioBytes) { audio.chunks.push(data); audio.bytes += data.length; }
        return;
      }
      let msg;
      try { msg = JSON.parse(data); } catch { return log('bad JSON from robot'); }
      onMessage(msg);
    });
    ws.on('close', () => {
      clearInterval(beat);
      if (robot === ws) { robot = null; abortActive(); log('robot disconnected'); }
      for (const resolve of pending.values()) resolve({ error: 'disconnected' });
    });
  });

  return new Promise((resolve) => {
    server.listen(cfg.port, cfg.host, () => {
      const port = server.address().port;
      log(`brain listening on ${cfg.host}:${port} model=${cfg.model}`);
      resolve({
        port,
        close: () => new Promise((done) => {
          abortActive(); clearInterval(remindTimer);
          for (const c of wss.clients) c.terminate();
          wss.close();
          server.close(() => { memory.close(); done(); });
        }),
      });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) startBrain();
