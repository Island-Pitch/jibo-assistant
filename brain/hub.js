// Stand-in for the retired Jibo cloud "Hub" that Jibo's own listening service (jetstream) streams speech to.
// Jibo hears "Hey Jibo", beamforms and streams the utterance as LINEAR16 (16 kHz mono s16le) over
// ws://127.0.0.1:8020/v1/listen on the robot, which the SSH tunnel brings here. We detect end of speech,
// transcribe with Whisper and answer with the Hub's LISTEN result. No token checks: only processes on
// Jibo can reach this port (tunnel -R binds the robot's loopback), and the brain itself binds 127.0.0.1.
// Protocol reference: tools/JiboExperiments/OpenJibo/docs/DesignDoc/hub-service-design.md
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';

export const HUB_PATHS = new Set(['/listen', '/v1/listen', '/proactive', '/v1/proactive']);

// ponytail: RMS energy gate against a running noise floor, no VAD model. Jibo already gated on the wake word
// and beamformed, but boosts gain ~15-20 dB, so his room floor sits around 800 RMS. Loud = above
// max(speechRms, floor * floorRatio). Tune floorRatio / silenceMs if it cuts people off or waits too long.
export const VAD = { rate: 16000, frameMs: 30, speechRms: 600, floorRatio: 2.5, voiceRatio: 0.3, followupMs: 8000, silenceMs: 900, sosTimeoutMs: 6000, maxSpeechMs: 20000, stallMs: 1200,
  wordsRms: 900, wordsRatio: 3.5, wordsMin: 3 };

const mkMsg = (type, data, extra = {}) => JSON.stringify({ type, msgID: randomUUID(), ts: Date.now(), data, ...extra });

export function rms(pcm) {
  const n = pcm.length >> 1;
  if (!n) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2); s += v * v; }
  return Math.sqrt(s / n);
}

// Feed PCM in any chunk size; returns 'sos' once speech starts, 'eos' once it ends, else null.
export class Endpointer {
  constructor(v = VAD) {
    this.v = v; this.frameBytes = (v.rate * v.frameMs / 1000) * 2;
    this.buf = Buffer.alloc(0); this.ms = 0; this.speechAt = -1; this.quietMs = 0; this.done = false; this.rmsLog = [];
  }
  get trace() { const t = []; for (let i = 0; i < this.rmsLog.length; i += 3) t.push(Math.max(...this.rmsLog.slice(i, i + 3))); return t.join(','); }
  get levels() { const r = [...this.rmsLog].sort((a, b) => a - b); return r.length ? `${r[0]}/${r[r.length >> 1]}/${r[r.length - 1]}` : 'none'; }
  // Was anyone really talking? Whisper turns a quiet room into "Thank you." Of 81 real captures, 72 pass.
  // The 9 dropped had 0 to 2 loud tenths of a second: mostly a quiet room, maybe some faint speech or speech over a loud room.
  // If he misses quiet people, lower wordsRatio.
  get words() { const loud = Math.max(this.v.wordsRms, (this.floor ?? 0) * this.v.wordsRatio); return this.trace.split(',').filter((x) => x >= loud).length >= this.v.wordsMin; }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    let ev = null;
    while (!this.done && this.buf.length >= this.frameBytes) {
      const level = Math.round(rms(this.buf.subarray(0, this.frameBytes))); this.rmsLog.push(level);
      // The voice is the loudest sustained level (3 frames in a row, so one bang doesn't count), slowly forgotten;
      // steady background talk or TV well below it counts as silence.
      this.voice = Math.max((this.voice ?? 0) * 0.998, Math.min(...this.rmsLog.slice(-3)));
      this.floor = Math.min(this.floor ?? level, level);
      const loud = level >= Math.max(this.v.speechRms, this.floor * this.v.floorRatio, this.voice * this.v.voiceRatio);
      this.buf = this.buf.subarray(this.frameBytes); this.ms += this.v.frameMs;
      if (this.speechAt < 0) {
        if (loud) { this.speechAt = this.ms; ev = 'sos'; }
        else if (this.ms >= this.v.sosTimeoutMs) { this.done = true; return 'sos_timeout'; }
      } else {
        this.quietMs = loud ? 0 : this.quietMs + this.v.frameMs;
        if (this.quietMs >= this.v.silenceMs) { this.done = true; return 'eos'; }
        if (this.ms - this.speechAt >= this.v.maxSpeechMs) { this.done = true; return 'eos'; }
      }
    }
    return ev;
  }
}

export function createHub({ transcribe, log }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

  wss.on('connection', (ws, req) => {
    const path = req.url.split('?')[0];
    log('hub connection', path, req.headers['x-jibo-transid'] ?? '');
    if (path.endsWith('/proactive')) {
      // Nothing proactive comes from here: answer every TRIGGER with "no action".
      ws.on('message', (data, bin) => {
        if (bin) return;
        const m = JSON.parse(data);
        if (m.type === 'TRIGGER') ws.send(mkMsg('PROACTIVE', {}, { final: true, ...(m.transID && { transID: m.transID }) }));
      });
      return;
    }
    let ep = null, pcm = [], started = 0, mode = 'default', transID;
    const msg = (type, data, extra) => mkMsg(type, data, { ...(transID && { transID }), ...extra });
    const finish = async (annotation) => {
      if (!ep) return;
      clearInterval(clock);
      log('hub audio', `bytes=${pcm.reduce((n, b) => n + b.length, 0)}`, `rms min/med/max=${ep.levels}`, `floor=${ep.floor}`, `trace(100ms)=${ep.trace}`);
      if (!annotation && !ep.words) annotation = 'SOS_TIMEOUT'; // only room noise: don't let Whisper guess
      const audio = Buffer.concat(pcm); pcm = []; ep = null;
      let text = '';
      if (!annotation) {
        ws.send(msg('EOS', null, { timings: { total: Date.now() - started } }));
        try { text = (await transcribe(audio, VAD.rate)).trim(); } catch (e) { log('hub stt error', e.message); }
        if (!text) annotation = 'GARBAGE';
      }
      log('hub listen', annotation ?? 'ok', `words=${text ? text.split(/\s+/).length : 0}`, `${(audio.length / 2 / VAD.rate).toFixed(1)}s`, `${Date.now() - started}ms`);
      ws.send(msg('LISTEN', {
        asr: { text, confidence: text ? 1 : 0, ...(annotation && { annotation }) },
        nlu: { intent: text ? 'unknown' : 'none', entities: {}, rules: [] },
        match: null,
      }, { final: true, timings: { total: Date.now() - started } }));
    };
    let nBin = 0, binBytes = 0, clock = null, lastAudio = 0;
    ws.on('close', (code) => clearInterval(clock) || log('hub closed', code, `text-msgs-seen binary=${nBin} bytes=${binBytes}`));
    ws.on('message', (data, bin) => {
      if (bin) nBin++, binBytes += data.length; else log('hub text'); // never the content
      if (bin) {
        if (!ep) return;
        pcm.push(data); lastAudio = Date.now();
        const ev = ep.push(data);
        if (ev === 'sos') ws.send(msg('SOS', null, { timings: { total: Date.now() - started } }));
        else if (ev === 'eos') finish();
        else if (ev === 'sos_timeout') finish('SOS_TIMEOUT');
        return;
      }
      let m; try { m = JSON.parse(data); } catch { return; }
      if (m.type === 'LISTEN') {
        // Jibo sends mode "" for a normal spoken turn
        mode = m.data?.mode || 'default'; started = Date.now(); pcm = []; transID = m.transID;
        // A follow-up (no wake word) is short; don't let a noisy room hold it.
        const limit = m.data?.hotphrase === false ? VAD.followupMs : VAD.maxSpeechMs;
        ep = mode.startsWith('CLIENT_') ? null : new Endpointer();
        // Wall-clock fallback: Jibo may stop streaming once his own end-of-speech fires.
        clearInterval(clock); lastAudio = Date.now();
        if (ep) clock = setInterval(() => {
          if (!ep) return clearInterval(clock);
          const now = Date.now();
          if (ep.speechAt < 0 && now - started > VAD.sosTimeoutMs) finish('SOS_TIMEOUT');
          else if (ep.speechAt >= 0 && now - lastAudio > VAD.stallMs) finish();
          // A person answering pauses; a follow-up still going at the limit is a TV or people talking to each other.
          else if (ep.speechAt >= 0 && now - started > limit) finish(limit === VAD.followupMs ? 'SOS_TIMEOUT' : undefined);
        }, 200);
      } else if (m.type === 'CLIENT_ASR' && m.data?.text) {
        ws.send(msg('LISTEN', { asr: { text: m.data.text, confidence: 1 }, nlu: { intent: 'unknown', entities: {}, rules: [] }, match: null }, { final: true }));
      } else if (m.type !== 'CONTEXT') log('hub ignored', m.type);
    });
  });

  // Token request: Jibo asks its "entrypoint" (AWS-JSON style POST with x-amz-target) for a Hub token first.
  function handleHttp(req, res) {
    const target = String(req.headers['x-amz-target'] ?? '');
    if (req.method !== 'POST' || !target) return false;
    req.resume();
    res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' });
    if (/CreateHubToken|CreateAccessToken/.test(target)) res.end(JSON.stringify({ token: 'local-hub', expires: Date.now() + 3_600_000 }));
    else { log('hub entrypoint ignored', target); res.end('{}'); }
    return true;
  }

  return { drop: () => wss.clients.forEach((c) => c.terminate()), handleUpgrade: (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req)), handleHttp };
}
