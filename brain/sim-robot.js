// Simulated Jibo: chat with the brain from a terminal, before (or without) the robot.
//   node sim-robot.js [ws://127.0.0.1:8020/agent]
// Type a line to "say" it. Commands: /speaker <name>, /event <name>, /cancel, /quit
import WebSocket from 'ws';
import readline from 'node:readline';

const url = process.argv[2] ?? 'ws://127.0.0.1:8020/agent';
const ws = new WebSocket(url);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let speaker = null, turnSeq = 0, turn = null;

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', robot: 'sim', version: '0.1.0', caps: ['sim'] }));
  ws.send(JSON.stringify({ type: 'context', speaker, people: [], room: { light: 0.7, noise: 0.2, activity: 0.1 }, battery: { level: 1, plugged: true }, held: false, privacy: false }));
  console.log(`connected to ${url} — type to talk, /quit to exit`);
  rl.prompt();
});

ws.on('message', (data) => {
  const m = JSON.parse(data);
  switch (m.type) {
    case 'say': console.log(`  JIBO says: ${m.esml}`); break;
    case 'screen': console.log(`  [screen:${m.view}] ${JSON.stringify(m.data)}`); break;
    case 'transcript': console.log(`  [heard] ${m.text}`); break;
    case 'act':
      console.log(`  [act] ${JSON.stringify(m)}`);
      if (m.req) ws.send(JSON.stringify({ type: 'result', req: m.req, ok: true }));
      break;
    case 'photo.request':
      console.log('  [camera] (simulator has no camera)');
      ws.send(JSON.stringify({ type: 'photo', req: m.req, error: 'simulator has no camera' }));
      break;
    case 'turn.end': console.log(`  [turn end${m.followup ? ', listening for follow-up' : ''}]`); rl.prompt(); break;
    case 'ping': ws.send(JSON.stringify({ type: 'pong' })); break;
    default: console.log('  ', m);
  }
});

ws.on('close', (code, reason) => { console.log(`disconnected ${code} ${reason}`); process.exit(0); });
ws.on('error', (err) => { console.error(err.message); process.exit(1); });

rl.on('line', (line) => {
  const [cmd, ...rest] = line.trim().split(' ');
  if (cmd === '/quit') return ws.close();
  if (cmd === '/speaker') { speaker = rest.join(' ') || null; console.log(`speaker = ${speaker}`); return rl.prompt(); }
  if (cmd === '/event') { ws.send(JSON.stringify({ type: 'event', name: rest[0], data: {} })); return rl.prompt(); }
  if (cmd === '/cancel') { ws.send(JSON.stringify({ type: 'cancel', turn })); return rl.prompt(); }
  if (!line.trim()) return rl.prompt();
  turn = `sim${++turnSeq}`;
  ws.send(JSON.stringify({ type: 'utterance', turn, text: line, confidence: 1, speaker }));
});
