import { danceFor, pictureFor, addPicture, hasPicture } from '../expressions.js';
import { SentenceBuffer, wellFormed } from '../esml.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHANCE, script, express, show, SHOW_NAMES, SHOWS, GESTURES, BODY_ONLY, pictures } from '../expressions.js';

const pic = (t) => `<anim cat='emoji' filter='&(${t})' layers='!(audio)' nonBlocking='true'/>`;

test('a picture word shows its picture every time: singular, plural, capital, two words', () => {
  assert.equal(express('I love a cheeseburger!'), `I love a ${pic('burger')} cheeseburger!`);
  assert.equal(express('Cheeseburgers are great.'), `${pic('burger')} Cheeseburgers are great.`);
  assert.equal(express('Two hot dogs and coffee.'), `Two ${pic('hotdog')} hot dogs and coffee.`);
  assert.equal(express('Puppies!'), `${pic('dog')} Puppies!`);
  assert.equal(express('Be careful, the category is closed.'), 'Be careful, the category is closed.');
});

test('a picture wins over a gesture in the same sentence; text inside tags is not a word', () => {
  assert.equal(express("<anim cat='happy' nonBlocking='true'/> I like pizza."), `I like ${pic('pizza')} pizza.`);
  assert.equal(express("<style set='enthusiastic'>Hello pizza</style>"), `<style set='enthusiastic'>Hello ${pic('pizza')} pizza</style>`);
});

test('gestures move his body; unknown ones are dropped; the model can ask for a picture', () => {
  assert.equal(express("<anim cat='happy' nonBlocking='true'/> Hi."), "<anim cat='happy' filter='!(audio-only,eye-only,loop)' nonBlocking='true'/> Hi.");
  assert.equal(express("<anim cat='moonwalk'/> Hi."), 'Hi.');
  assert.equal(express("<anim cat='emoji' filter='&(hot-dog)'/> Yum."), `${pic('hotdog')} Yum.`);
});

test('chance games report the result they show', () => {
  for (let i = 0; i < 20; i++) {
    const c = CHANCE['flip-coin'](); assert.ok(c.filter.endsWith(c.result));
    const d = CHANCE['roll-two-dice'](); const [, a, b] = /_(\d)_(\d)$/.exec(d.name); assert.ok(d.result.endsWith(`total ${+a + +b}`));
  }
  assert.equal(show('constructor'), null);
});

test("every name exists in Jibo's animation database", { skip: !process.env.ANIMDB }, () => {
  const all = Object.values(JSON.parse(readFileSync(process.env.ANIMDB, 'utf8')));
  const find = (cat, filter = '') => {
    const groups = filter.split(/,(?![^(]*\))/).filter(Boolean).map((t) => /^([!?&]?)\(?([^)]*)\)?$/.exec(t)).map(([, op, v]) => [op, v.split(',')]);
    return all.filter((a) => a.categories.includes(cat) && groups.every(([op, v]) =>
      op === '!' ? !v.some((x) => a.metaTerms.includes(x)) : op === '?' ? v.some((x) => a.metaTerms.includes(x)) : v.every((x) => a.metaTerms.includes(x))));
  };
  const missing = [];
  for (const t of new Set(pictures().values())) if (!find('emoji', t).length) missing.push(`picture ${t}`);
  for (const g of GESTURES) { const f = find(g, BODY_ONLY); if (f.filter((a) => a.layers.Body).length < f.length * 0.8 || !f.length) missing.push(`gesture ${g}`); }
  for (const [n, s] of Object.entries(SHOWS)) if (typeof s === 'string' ? !all.some((a) => a.name === s) : !find(...s).length) missing.push(`show ${n}`);
  for (let i = 1; i <= 6; i++) for (let j = 1; j <= 6; j++) for (const n of [`two_dice_roll_${i}_${j}`, `single_dice_roll_0${j}`]) if (!all.some((a) => a.name === n)) missing.push(n);
  assert.deepEqual(missing, []);
  assert.ok(SHOW_NAMES.length > 80);
});

const speak = (t) => { const b = new SentenceBuffer(); return [...b.push(t), ...b.flush()]; };
test('tool calls written as text are never read out', () => {
  assert.deepEqual(speak("Bye! animate{show: 'fart'}"), ['Bye!']);
  assert.deepEqual(speak("Sure. set_timer {seconds: 5"), ['Sure.']);
  assert.deepEqual(speak('Okay. end_conversation()'), ['Okay.']);
  assert.deepEqual(speak('Wow. show_screen{body:<|"|>They eat. They drink.<|"|>,view:<|"|>answer<|"|>} Bye now.'), ['Wow.', 'Bye now.']);
  assert.deepEqual(speak("<style set='neutral'/> I like it. Do you?"), ['I like it.', 'Do you?']);
});
test('a style spanning sentences is closed and reopened; made-up styles become neutral', () => {
  assert.deepEqual(speak("<style set='enthusiastic'>One! Two!</style> Three."), ["<style set='enthusiastic'>One! </style>", "<style set='enthusiastic'>Two!</style> Three."].map((x) => x.replace('! </', '!</')));
  assert.deepEqual(speak("<style set='gentle'>Hi.</style>"), ["<style set='neutral'>Hi.</style>"]);
});
test('a show splits speech in order', () => {
  assert.deepEqual(script("Watch! <show name='magic-trick'/> Ta-da."), ['Watch! ', { name: 'jiboji_MagicTrick_01' }, ' Ta-da.']);
  assert.deepEqual(script("<show name='nonsense'/> Hi."), [' Hi.']);
  assert.deepEqual(script("<style set='enthusiastic'><show name='fart'/> Oops!</style>"), [{ name: 'Fart_01' }, ' Oops!']);
});

test("tags Jibo's parser would reject are repaired", () => {
  assert.equal(wellFormed("<style set='news'>Hi <break size='0.5'> there.</style>"), "<style set='news'>Hi <break size='0.5'/> there.</style>");
  assert.equal(wellFormed('Hi</style> <pitch add="1">you <style set="news">all</pitch>'), 'Hi <pitch add="1">you <style set="news">all</style></pitch>');
  assert.equal(wellFormed("<style set='news'/>Hi <anim cat='happy'>x</anim> <break si"), "Hi <anim cat='happy'/>x ");
});

test('the thing the person asked about gets a picture even if he never says it', () => {
  assert.equal(pictureFor('what do you think about cheeseburgers?'), 'burger');
  assert.equal(pictureFor('what time is it'), null);
  const s = addPicture("<anim cat='happy'/> They look <style set='news'>tasty.</style>", 'burger');
  assert.ok(hasPicture(s));
  assert.match(s, /^<anim cat='emoji' filter='&\(burger\)'[^>]*\/> They look <style set='news'>tasty\.<\/style>$/);
});

test('plain dance requests skip the model; anything else does not', () => {
  for (const [q, want] of [['Do a silly dance.', 'dance-silly'], ['Dance!', 'dance-upbeat'], ['can you dance for me please', 'dance-upbeat'],
    ['Could you do the robot dance?', 'dance-robot'], ['Please do a waltz dance.', 'dance-waltz'], ['Do you dance?', null], ["Don't dance.", null], ['Do a sad dance', null],
    ['What is a tango dance?', null], ['Who invented dance?', null], ['My sister teaches dance', null], ['Do a constructor dance', null]]) assert.equal(danceFor(q), want ?? null, q);
});
