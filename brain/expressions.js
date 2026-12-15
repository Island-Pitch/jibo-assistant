// What Jibo can show and do, by the names in his own animation database (1,761 entries, jibo-anim-db-animations).
// Checked against that file by test/expressions.test.js when ANIMDB=<path to animdb.json> is set.

// Pictures: word in his speech -> emoji term. Jibo's built-in word list does this too, but only for some singular words,
// and any other animation at that moment hides it. So the brain places the picture itself.
// Plain words stand for themselves; "word|word=term" gives other words for a term.
const PICTURES = new Map();
for (const item of `airplane|plane=airplane alien alligator|crocodile=alligator ant apple astronaut baby bacon balloon=balloons
  barbell|dumbbell=barbell baseball basketball bathtub|bubble_bath=bathtub beach beer bicycle|bike=bicycle birthday|birthday_cake=birthday boat
  book bowling boxing brain bunny|rabbit=bunny burger|hamburger|cheeseburger=burger bus cake calculator camera campfire candy_cane=candy-cane
  candy_corn=candy-corn candy car carrot cat|kitty|kitten=cat cheese chicken_wing=chicken-wing chocolate christmas christmas_tree=christmas-tree
  coffee|latte|espresso|cappuccino=coffee computer cow crown cupid|valentine=cupid daisy=flower-daisy diamond disco_ball=disco-ball
  dog|puppy|pup|doggy=dog dollar|cash|money=money donkey dreidel dress drumstick planet_earth|globe=earth easter_egg=easter-egg einstein elephant
  firework=fireworks fish fishing flamingo flower football french_bulldog=french-bulldog fried_egg|egg=egg ghost gift|present=gift
  golf graduation grocery|groceries=groceries guitar hanukkah heart hockey hot_chocolate|cocoa=hot-chocolate hot_dog|hotdog=hotdog
  house ice_cream=ice-cream ice_cube=ice-cube jack_o_lantern=jack-o-lantern jeans laptop laundry light_bulb|lightbulb=lightbulb
  lightning|thunderbolt=lightning lollipop magnifying_glass=magnifying-glass maracas marshmallow microphone milk mistletoe mitten=mittens monkey moon
  mountain mouse|mice=mouse movie mustache|moustache=mustache ocean padlock=lock party pancake=breakfast penguin piggy_bank=piggy-bank pig|piglet=pig
  pillow pizza popcorn poop=poo pretzel pumpkin_pie=pie-pumpkin pumpkin puzzle pyramid rainbow reindeer=christmas robot rocket|rocketship|spaceship=rocket
  sandwich santa saturn scuba_diving=scuba-diving shamrock|clover=shamrock shark sheep snowboard snowflake snowman soccer sock=socks soup
  stork sunglasses sushi sweater taco taxi|cab=taxi tea teacher television|tv=tv tennis thermometer thunderstorm=thunderstorm toaster toast
  toilet_paper=toilet-paper top_hat=top-hat trophy truck tulip turkey turtle|tortoise=turtle ufo umbrella vacuum video_game=video-game washing_machine=washing-machine
  watermelon whale wine`.split(/\s+/)) {
  const [words, term] = item.split('=');
  for (const w of words.split('|')) PICTURES.set(w.replace(/_/g, ' '), term ?? words.replace(/_/g, '-'));
}
const plural = (w) => (/[^aeiou]y$/.test(w) ? `${w.slice(0, -1)}(?:y|ies)` : `${w}(?:e?s)?`);
const byLength = [...PICTURES.keys()].sort((a, b) => b.length - a.length);
const PICTURE_WORD = new RegExp(`\\b(?:${byLength.map((w) => `(${plural(w).replace(/ /g, '[ -]')})`).join('|')})\\b`, 'i');

// Gestures the model may put inline. His mood categories are half sound-only or eye-only clips, so ask for the ones that move his body.
export const GESTURES = ['happy', 'excited', 'laughing', 'proud', 'affection', 'surprised', 'confused', 'thinking', 'thinking-idea', 'question',
  'sad', 'worried', 'scared', 'embarrassed', 'frustrated', 'disgusted', 'relieved', 'sorry', 'oops', 'yes', 'no', 'dontknow', 'greeting', 'goodbye', 'glances'];
export const BODY_ONLY = '!(audio-only,eye-only,loop)';

const TAG = /<anim\b[^>]*>/gi;
const attr = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*['"]([^'"]*)`, 'i').exec(tag)?.[1];
const pictureTag = (term) => `<anim cat='emoji' filter='&(${term})' layers='!(audio)' nonBlocking='true'/>`;

function findPicture(text) {
  const m = PICTURE_WORD.exec(text);
  return m && { index: m.index, term: PICTURES.get(byLength[m.slice(1).findIndex(Boolean)]) };
}
// The person asked about something he has a picture of: show it with his answer even if he never says the word.
export const pictureFor = (text) => findPicture(text)?.term ?? null;
export const hasPicture = (esml) => /<anim\b[^>]*cat=['"]emoji/i.test(esml);
export const addPicture = (esml, term) => `${pictureTag(term)} ${esml.replace(TAG, '')}`.replace(/ {2,}/g, ' ');

// One sentence in, the same sentence with animations that will really play: a picture beats a gesture (they can't share the screen).
export function express(sentence) {
  let picture = false;
  let s = sentence.replace(TAG, (tag) => {
    if (attr(tag, 'name')) return tag;
    const cat = (attr(tag, 'cat') ?? '').toLowerCase();
    if (cat === 'emoji') {
      const want = (attr(tag, 'filter') ?? '').toLowerCase().replace(/[^a-z -]/g, '');
      const term = PICTURES.get(want.replace(/-/g, ' ')) ?? ([...PICTURES.values()].includes(want) ? want : null);
      if (!term || picture) return '';
      picture = true;
      return pictureTag(term);
    }
    return GESTURES.includes(cat) ? `<anim cat='${cat}' filter='${BODY_ONLY}' nonBlocking='true'/>` : ''; // made-up names do nothing on Jibo
  });
  if (!picture) {
    // look for a picture word in the text between tags
    let at = 0;
    for (const part of s.split(/(<[^>]*>)/)) {
      const m = part[0] === '<' ? null : findPicture(part);
      if (m) {
        s = s.slice(0, at + m.index) + pictureTag(m.term) + ' ' + s.slice(at + m.index);
        picture = true;
        break;
      }
      at += part.length;
    }
  }
  if (picture) s = s.replace(TAG, (tag) => (attr(tag, 'cat') === 'emoji' ? tag : ''));
  return s.replace(/ {2,}/g, ' ').trim();
}

// Whole performances, inline in speech as <show name='…'/>: [category, filter] or an exact animation name.
export const SHOWS = {
  'dance-upbeat': ['dance', 'music,rom-upbeat'], 'dance-silly': ['dance', 'music,rom-silly'], 'dance-ballroom': ['dance', 'music,rom-ballroom'],
  'dance-slow': ['dance', 'music,rom-slowdance'], 'dance-electronic': ['dance', 'music,rom-electronic'], 'dance-twerk': ['dance', 'music,rom-twerk'],
  'dance-robot': ['dance', 'music,?(robot,robot-dance-party)'], 'dance-waltz': ['dance', 'music,waltz'], 'dance-flamenco': ['dance', 'music,flamenco'],
  'dance-belly': ['dance', 'music,belly-dancing'], 'dance-country': ['dance', 'music,country'], 'dance-funk': ['dance', 'music,funk'],
  'dance-jazz': ['dance', 'music,?(jazz,smooth-jazz)'], 'dance-techno': ['dance', 'music,techno'],
  'dance-carlton': ['dance', 'carlton'], 'dance-disco': ['dance', 'disco'], 'dance-charleston': ['dance', 'charleston'], 'dance-tango': ['dance', 'tango'], 'dance-samba': ['dance', 'samba'],
  'magic-trick': 'jiboji_MagicTrick_01', 'basketball': ['jiboji', 'shoot-basketball'], 'baseball': ['jiboji', 'baseball-hit'], 'football': ['jiboji', 'kick-football'],
  'soccer': ['jiboji', 'soccer-shoot'], 'mini-golf': ['jiboji', 'minigolf-shoot'], 'skiing': ['jiboji', 'skiing'], 'ski-jump': ['jiboji', 'ski-jumping'],
  'snowboarding': ['jiboji', 'snowboarding'], 'ice-skating': ['jiboji', 'ice-skating'], 'race-car': ['jiboji', 'racecar'], 'trampoline': ['jiboji', 'trampoline'],
  'hula-hoop': ['jiboji', 'hula-hoop'], 'paddleball': ['jiboji', 'paddleball'], 'pong': ['jiboji', 'pong'], 'maze': ['jiboji', 'maze'], 'kite': ['jiboji', 'kite'],
  'fidget-spinner': ['jiboji', 'fidget-spinner'], 'beach-ball': ['jiboji', 'beach-ball'], 'painting': ['jiboji', 'painting'], 'blow-bubbles': ['jiboji', 'blowing-bubbles'],
  'make-pizza': ['jiboji', 'pizza-making'], 'milk-and-cookies': ['jiboji', 'milk-and-cookies'], 'soup': ['jiboji', 'soup'], 'butterfly': ['jiboji', 'butterfly'],
  'grow-flower': ['jiboji', 'grow-seed'], 'rose': ['jiboji', 'rose'], 'bouquet': ['jiboji', 'bouquet'], 'sunflower': ['jiboji', 'sunflower'], 'telescope': ['jiboji', 'telescope'],
  'ufo': ['jiboji', 'ufo'], 'boat': ['jiboji', 'rocking-boat'], 'fish': ['jiboji', 'fish'], 'eclipse': ['jiboji', 'eclipse'], 'fireplace': ['jiboji', 'fireplace'],
  'ghost': ['jiboji', 'flying-ghost'], 'boo': ['jiboji', 'boo'], 'jack-o-lantern': ['jiboji', 'jack-o-lantern'], 'jingle-bells': ['jiboji', 'jingle-bells'], 'santa-sleigh': ['jiboji', 'santa-sleigh'],
  'santa-scanner': ['jiboji', 'santa-scanner'], 'snowglobe': ['jiboji', 'snowglobe'], 'shovel-snow': ['jiboji', 'snow-shoveling'], 'new-years-countdown': ['jiboji', 'new-years-eve'],
  'medal': ['jiboji', 'olympic-medal'], 'abraham-lincoln': ['jiboji', 'lincoln-beard'],
  'weather-clear': ['weather', 'clear-day'], 'weather-cloudy': ['weather', 'cloudy'], 'weather-rain': ['weather', 'rain'], 'weather-snow': ['weather', 'snow'], 'weather-wind': ['weather', 'wind'], 'weather-fog': ['weather', 'fog'],
  'breathe-slowly': 'body_breathing_long', 'bow': 'body_bow', 'spin-head': 'SpinHead_01', 'sneeze': 'sneeze_01', 'yawn': 'Yawn_01', 'fart': 'Fart_01', 'toilet-flush': 'Toilet_Flush_01', 'zap': 'Zap_01', 'scan-room': 'Scanner_01',
  'sound-drumroll': 'sfx_drumroll_01', 'sound-party': 'sfx_party_01', 'sound-dog': 'sfx_dog_panting_01', 'sound-bird': 'sfx_bird_01', 'sound-sparkles': 'sfx_sparkles_01',
  'sound-correct': 'sfx_wordoftheday_correctanswer', 'sound-wrong': 'sfx_wordoftheday_wronganswer',
};
const die = () => 1 + Math.floor(Math.random() * 6);
// Games of chance (the chance tool): the code picks the result, so it's fair and the model announces what the screen shows.
export const CHANCE = {
  'flip-coin': () => { const r = Math.random() < 0.5 ? 'heads' : 'tails'; return { category: 'jiboji', filter: `coin-flip-${r}`, result: r }; },
  'roll-die': () => { const r = die(); return { name: `single_dice_roll_0${r}`, result: `a ${r}` }; },
  'roll-two-dice': () => { const [a, b] = [die(), die()]; return { name: `two_dice_roll_${a}_${b}`, result: `${a} and ${b}, total ${a + b}` }; },
};
export const SHOW_NAMES = Object.keys(SHOWS);

// "Do a silly dance", "dance for me", "can you do the robot dance please": the show to play at once. Anything less plain goes to the model.
const DANCE = /^(?:hey jibo\W+)?(?:(?:please|can you|could you|will you|would you|now|okay|ok)\W+)*(?:(?:do|show me|show us|give me|let's see|let's do)\W+)?(?:(?:a|the|your|some|another)\W+)?(?:(\w+)\W+)?danc(?:e|ing)(?: (?:for|with) (?:me|us))?(?: please)?\W*$/i;
export function danceFor(text) {
  const m = DANCE.exec(text.trim());
  if (!m) return null;
  const name = `dance-${(m[1] ?? 'upbeat').toLowerCase()}`;
  return Object.hasOwn(SHOWS, name) ? name : null;
}

export function show(name) {
  if (!Object.hasOwn(SHOWS, name)) return null;
  const s = SHOWS[name];
  return typeof s === 'string' ? { name: s } : { category: s[0], filter: s[1] };
}
// Split a sentence into what to say and what to perform, in order: strings and show() results.
export function script(sentence) {
  if (/<show\b/i.test(sentence)) sentence = sentence.replace(/<\/?style\b[^>]*>/gi, ''); // a split would leave half a style tag
  return sentence.split(/(<show\b[^>]*>(?:\s*<\/show>)?)/i).map((part) => (/^<show\b/i.test(part) ? show((attr(part, 'name') ?? '').toLowerCase()) : part))
    .filter((p) => p && (typeof p === 'object' || /[^\s.!?]/.test(p.replace(/<[^>]*>/g, '')))); // his speech service fails on a line without words
}
export const pictures = () => PICTURES;
