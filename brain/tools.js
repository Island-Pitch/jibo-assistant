// Tools the LLM can call. Each maps to a protocol message or a box-side capability.
// Access: each tool has a minimum level (guest < known < owner). The owner can change it with people.js;
// a tool without a default is owner-only. The model is only offered tools the speaker may use, and
// runTool() checks again, so a tool the model invents or guesses still can't run.
import { LEVEL } from './memory.js';
import { CHANCE } from './expressions.js';

const fn = (name, description, properties = {}, required = []) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

// Days to the next one of a repeating reminder.
const REPEAT = { daily: () => 1, weekdays: (day) => ({ 5: 3, 6: 2 })[day] ?? 1, weekly: () => 7 };
export function nextDue(due, repeat, now = Date.now()) { // by calendar day, so 8:00 stays 8:00 when the clocks change
  const d = new Date(due);
  do d.setDate(d.getDate() + REPEAT[repeat](d.getDay())); while (d <= now);
  return d.getTime();
}
const when = (ms) => new Date(ms).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export const TOOLS = [
  fn('show_screen', "Show information on a card below Jibo's eye. Use for anything with numbers, lists, steps or that the user should glance at; keep spoken replies short and put details here. The card is small: a short title and at most 3 short lines, or a list of up to 6 short items.", {
    view: { type: 'string', enum: ['answer', 'list', 'status'] },
    title: { type: 'string' },
    body: { type: 'string', description: 'A few short lines of text.' },
    items: { type: 'array', items: { type: 'string' }, description: 'For list view.' },
  }, ['view', 'title']),
  fn('look', 'Turn Jibo to look somewhere.', {
    target: { type: 'string', enum: ['left', 'right', 'up', 'down', 'center', 'speaker'] },
  }, ['target']),
  fn('chance', 'Flip a coin or roll dice, shown on Jibo\'s screen. Returns the random result.', {
    game: { type: 'string', enum: Object.keys(CHANCE) },
  }, ['game']),
  fn('take_photo', "Look through Jibo's camera and answer a question about what is visible. Only use when the user asks Jibo to look at something.", {
    question: { type: 'string' },
  }, ['question']),
  fn('remember', 'Save a lasting fact worth knowing in future conversations.', {
    fact: { type: 'string' },
    about_speaker: { type: 'boolean', description: 'True if the fact is about the person speaking.' },
  }, ['fact']),
  fn('recall', 'Search saved facts.', { query: { type: 'string' } }, ['query']),
  fn('set_reminder', 'Remind the person speaking about something later: Jibo says it out loud when it is due. Use this whenever someone says "remind me", even for a few minutes from now. If they did not say when, ask first. If AM or PM is unclear, use whichever comes next. To change a reminder, cancel it and set a new one.', {
    text: { type: 'string', description: 'What to remind them of, worded as Jibo will say it to them: "call Sam", "your dentist appointment is at 5".' },
    in_minutes: { type: 'number', description: 'For "in 20 minutes" or "in 2 hours".' },
    at: { type: 'string', description: 'For a day or clock time: local date and time, like 2026-03-09T16:00.' },
    repeat: { type: 'string', enum: Object.keys(REPEAT), description: 'Only if they want it again and again; "at" is then the first time.' },
  }, ['text']),
  fn('list_reminders', 'The reminders of the person speaking, with their numbers. Use it before cancelling or changing one.'),
  fn('cancel_reminder', 'Cancel one reminder by its number from list_reminders.', { number: { type: 'integer' } }, ['number']),
  fn('set_timer', 'Start a timer on Jibo. Jibo shows it on screen and announces when it is done.', {
    seconds: { type: 'integer', minimum: 1 }, label: { type: 'string' },
  }, ['seconds']),
  fn('set_volume', "Set Jibo's speaker volume.", { level: { type: 'number', minimum: 0, maximum: 1 } }, ['level']),
];

export const DEFAULT_LEVELS = {
  show_screen: LEVEL.guest, look: LEVEL.guest, chance: LEVEL.guest, set_timer: LEVEL.guest,
  set_volume: LEVEL.guest,
  set_reminder: LEVEL.guest, // offered to everyone so he can say why not; without it the model fakes one with a timer
  list_reminders: LEVEL.known, cancel_reminder: LEVEL.known, // each person's own only
  remember: LEVEL.known, recall: LEVEL.known, // scoped to the speaker's own facts below owner
  take_photo: LEVEL.owner,
};

// Plug-in point for skills (home automation etc.): addTool(definition, handler, { level, confirmPrompt }).
// handler(args, ctx) returns a string for the model. confirmPrompt(args) is what Jibo asks out loud when the
// tool's level is 'confirm'; write it in code, never let the model word its own confirmation question.
const EXTRA = new Map();
export function addTool(def, handler, { level = LEVEL.owner, confirmPrompt } = {}) {
  TOOLS.push(def);
  DEFAULT_LEVELS[def.function.name] = level;
  EXTRA.set(def.function.name, { handler, confirmPrompt });
}

export const levelOf = (memory, name) => memory.toolLevel(name, DEFAULT_LEVELS[name] ?? LEVEL.owner);
// confirm-level tools are offered to the owner; the confirmation itself happens in runTool
const needs = (memory, name) => Math.min(levelOf(memory, name), LEVEL.owner);
export const toolsFor = (memory, level) => TOOLS.filter((t) => level >= needs(memory, t.function.name));

// Ask on the robot. Only the robot's answer counts: a head touch while an owner is in view,
// or a spoken yes from the verified owner. Anything else (no, silence, timeout, privacy) is a no.
async function confirmOnRobot(name, args, ctx) {
  const extra = EXTRA.get(name);
  const prompt = extra?.confirmPrompt?.(args) ?? `Should I ${name.replace(/_/g, ' ')}?`;
  const r = await ctx.link.request({ type: 'confirm.request', prompt }, ctx.confirmTimeoutMs ?? 30000);
  const isOwner = (id) => ctx.memory.person(id)?.level >= LEVEL.owner;
  const ok = r.ok === true && (r.by === 'touch' ? (r.people ?? []).some(isOwner) : r.by === 'voice' && r.verified && isOwner(r.speaker));
  return ok;
}

// ctx: { link, memory, who: {id, name, level}, turn, vision, state }
export async function runTool(name, args, ctx) {
  const { link, memory, who, turn } = ctx;
  if (!TOOLS.some((t) => t.function.name === name)) return `Unknown tool ${name}.`;
  if (who.level < needs(memory, name)) return 'Not allowed for this person. Politely say you can only do that for the owner.';
  if (levelOf(memory, name) >= LEVEL.confirm && !(await confirmOnRobot(name, args, ctx))) {
    return 'Not confirmed, so it was NOT done. Tell the user it was cancelled.';
  }
  const owner = who.level >= LEVEL.owner;
  if (EXTRA.has(name)) return EXTRA.get(name).handler(args, ctx);
  switch (name) {
    case 'show_screen':
      link.send({ type: 'screen', turn, view: args.view, data: { title: args.title, body: args.body, items: args.items } });
      return 'Shown.';
    case 'look':
      link.send({ type: 'act', action: 'look', target: args.target });
      return 'Looking.';
    case 'chance': {
      if (!Object.hasOwn(CHANCE, args.game)) return 'Unknown game.';
      const { result, ...anim } = CHANCE[args.game]();
      link.send({ type: 'act', action: 'anim', ...anim });
      return `It came up ${result}. The screen is showing it: announce it in one short sentence.`;
    }
    case 'take_photo': {
      const photo = await link.request({ type: 'photo.request' }, 15000);
      if (photo.error || !photo.jpeg) return `Could not take a photo: ${photo.error ?? 'no image'}`;
      return await ctx.vision(args.question, photo.jpeg);
    }
    case 'remember':
      // only the owner saves household facts; everyone else's facts are about themselves
      if (!owner && !who.id) return 'Not allowed: I can only remember things for people I know.';
      memory.remember(args.fact, owner && !args.about_speaker ? null : who.id);
      return 'Saved.';
    case 'recall': {
      const facts = memory.recall(args.query, who.id, owner);
      return facts.length ? facts.map((f) => `- ${f.text}`).join('\n') : 'Nothing saved about that.';
    }
    case 'set_reminder': {
      if (!who.id || who.level < LEVEL.known) return "NOT saved, and don't use a timer instead. Tell them you didn't recognize them, and reminders are only for people you know: they can look at you, say Hey Jibo and ask again.";
      const text = String(args.text ?? '').replace(/<[^>]*>/g, '').trim().slice(0, 200);
      const at = String(args.at ?? '').slice(0, 16); // any time zone the model adds is dropped: it's always local time
      const due = args.in_minutes > 0 ? Date.now() + args.in_minutes * 60_000 : /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(at) ? new Date(at).getTime() : NaN;
      if (!text || Number.isNaN(due)) return 'NOT saved: what to remind or the time is missing. Ask them.';
      if (due <= Date.now()) return `NOT saved: ${when(due)} has already passed. Ask which time they mean.`;
      const repeat = Object.hasOwn(REPEAT, args.repeat ?? '') ? args.repeat : null;
      memory.addReminder(who.id, text, due, repeat);
      return `Saved for ${when(due)}${repeat ? `, ${repeat}` : ''}. Tell them the day and time in one short sentence, so they can catch a mistake.`;
    }
    case 'list_reminders': {
      const list = who.id ? memory.reminders(who.id) : [];
      for (const r of list) if (r.said) memory.dropReminder(r.id, who.id); // they're being told now
      return list.length ? list.map((r) => `number ${r.id}: ${r.text}, ${r.said ? 'was due' : ''} ${when(r.due)}${r.repeat ? `, ${r.repeat}` : ''}`).join('\n') : 'No reminders.';
    }
    case 'cancel_reminder':
      return who.id && memory.dropReminder(Number(args.number), who.id) ? 'Cancelled.' : 'NOT cancelled: no reminder with that number. Check list_reminders.';
    case 'set_timer': {
      const id = `t${Date.now().toString(36)}`;
      link.send({ type: 'act', action: 'timer.set', id, seconds: args.seconds, label: args.label ?? '' });
      return `Timer ${id} started.`;
    }
    case 'set_volume':
      link.send({ type: 'act', action: 'volume', level: Math.min(1, Math.max(0, Number(args.level))) });
      return 'Volume set.';
  }
}
