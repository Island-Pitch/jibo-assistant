// Make LLM output safe for Jibo's ESML speech engine, and cut it into speakable sentences.

// Tags Jibo's speech engine understands (tools/Jibo-llm/esml-reference.js).
const ALLOWED = new Set(['anim', 'es', 'ssa', 'sfx', 'break', 'style', 'pitch', 'duration', 'say-as', 'phoneme', 'audio', 'show']); // show = a performance, see expressions.js
const STYLES = /^(neutral|sheepish|confused|confident|enthusiastic|news)$/i;

import { express } from './expressions.js';

export function sanitize(text) {
  return text
    // This model sometimes writes a tool call as text once it has started talking: never read that out.
    .replace(/\b\w+\s*\{[^}]*(\}|$)/g, '')
    .replace(/\b[a-z]+(_[a-z]+)+\(\)?/g, '')
    .replace(/<style\b[^>]*>/gi, (m) => (STYLES.test(/set\s*=\s*['"]([^'"]*)/i.exec(m)?.[1] ?? '') ? m : "<style set='neutral'>"))
    .replace(/<\/?([a-zA-Z][a-zA-Z-]*)\b[^>]*>/g, (m, tag) => (ALLOWED.has(tag.toLowerCase()) ? m : ''))
    .replace(/<(?![a-zA-Z/])/g, ' less than ')
    .replace(/&(?![a-zA-Z]+;|#\d+;)/g, ' and ')
    .replace(/[*#`]+/g, '') // markdown the model may emit; underscores kept (animation names use them)
    .replace(/[ \t]+/g, ' ')
    .trim();
}

// Jibo's parser throws the whole line away over one stray or unclosed tag (the model writes <style …/> or <break>), so repair them.
const EMPTY = new Set(['anim', 'ssa', 'sfx', 'break', 'audio', 'show']);
export function wellFormed(s) {
  const open = [];
  const out = s.replace(/<(\/?)([a-zA-Z-]+)([^>]*?)(\/?)>|<[^>]*$/g, (m, close, name, attrs, self) => {
    if (!name) return ''; // cut off mid-tag
    name = name.toLowerCase();
    if (EMPTY.has(name)) return close ? '' : `<${name}${attrs.trimEnd()}/>`;
    if (close) {
      if (!open.includes(name)) return '';
      let end = '';
      for (let n; n !== name;) end += `</${(n = open.pop())}>`;
      return end;
    }
    if (self) return '';
    open.push(name);
    return `<${name}${attrs}>`;
  });
  return out + open.reverse().map((n) => `</${n}>`).join('');
}

// Accumulates streamed text; push() returns complete sentences ready to speak.
// Never splits inside a tag. Long run-ons are cut at a comma past MAX.
const MAX = 300;
export class SentenceBuffer {
  buf = '';
  style = '';
  push(delta) {
    this.buf += delta;
    const out = [];
    let cut;
    while ((cut = this.#boundary()) > 0) {
      out.push(this.buf.slice(0, cut));
      this.buf = this.buf.slice(cut);
    }
    return out.map((x) => this.#finish(x)).filter(Boolean);
  }
  flush() {
    const rest = this.#finish(this.buf);
    this.buf = '';
    return rest ? [rest] : [];
  }
  // Each sentence is spoken as its own document, so a style that spans sentences must be closed and reopened.
  #finish(raw) {
    let s = this.style + sanitize(raw);
    const open = s.lastIndexOf('<style');
    this.style = open > s.lastIndexOf('</style>') ? s.slice(open, s.indexOf('>', open) + 1) : '';
    if (this.style) s += '</style>';
    s = express(wellFormed(s)).replace(/<style\b[^>]*>\s*<\/style>/g, '').trim();
    return s.replace(/<\/?style[^>]*>|<break[^>]*>/g, '').trim() ? s : '';
  }
  #boundary() {
    let inTag = false, comma = -1;
    const brace = this.buf.indexOf('{'); // a tool call written as text: keep it in one piece so sanitize() removes it all
    for (let i = 0; i < this.buf.length; i++) {
      const ch = this.buf[i];
      if (i === brace) { const end = this.buf.indexOf('}', i); if (end < 0) return -1; i = end; continue; }
      if (ch === '<') inTag = true;
      else if (ch === '>') inTag = false;
      else if (inTag) continue;
      else if ('.!?\n'.includes(ch)) {
        let j = i + 1;
        while (j < this.buf.length && `"')]`.includes(this.buf[j])) j++;
        if (j < this.buf.length && /\s/.test(this.buf[j])) return j + 1;
      } else if (ch === ',' && i > MAX) comma = i + 1;
    }
    return comma;
  }
}

// Did Jibo end on a question? Then he waits for a reply; otherwise the conversation is over.
export function endsWithQuestion(esml) {
  return /\?["')\]]*$/.test(String(esml ?? '').replace(/<[^>]*>/g, '').trim());
}
