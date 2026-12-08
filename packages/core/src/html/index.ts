import { named } from './entities.ts';

const windows1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const references = /&(?:#(?:[xX][0-9a-fA-F]+|[0-9]+);?|[a-zA-Z][a-zA-Z0-9]{0,30};?)/g;

export function decodeEntities(input: string, attribute = false): string {
  if (!input.includes('&')) return input;
  return input.replace(references, (ref, offset: number) => {
    if (ref[1] === '#') {
      const hex = ref[2]?.toLowerCase() === 'x';
      const value = parseInt(ref.slice(hex ? 3 : 2), hex ? 16 : 10);
      if (!value || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return '\ufffd';
      if (value >= 128 && value < 160) return windows1252[value - 128]!;
      return String.fromCodePoint(value);
    }
    // Only legacy names may omit the semicolon. Longest match wins.
    for (let n = ref.length; n > 1; n--) {
      const name = ref.slice(1, n);
      if (!Object.prototype.hasOwnProperty.call(named, name)) continue;
      const value = named[name];
      if (attribute && ref[n - 1] !== ';' && /[=a-zA-Z0-9]/.test(input[offset + n] ?? '')) return ref;
      return value + ref.slice(n);
    }
    return ref;
  });
}

type Span = { start: number; end: number };
export type HtmlToken = Span & (
  | { type: 'start'; tag: string; attrs: Record<string, string>; selfClosing: boolean }
  | { type: 'end'; tag: string }
  | { type: 'text'; value: string }
  | { type: 'skip' }
);

export const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const rawTags = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'textarea', 'title']);
const escapedRaw = new Set(['textarea', 'title']);
const spaces = /[\t\n\f\r ]/;
const nameChar = /[^\t\n\f\r />=<]/;
const tagChar = /[a-zA-Z0-9:_-]/;
const letter = /[a-zA-Z]/;

export function* tokenize(html: string): Generator<HtmlToken> {
  let i = 0;
  let raw = '';
  const closing = /<\/([a-zA-Z][a-zA-Z0-9:_-]*)(?=[\t\n\f\r >\/])/g;
  const size = html.length;
  while (i < size) {
    const start = i;
    if (raw) {
      closing.lastIndex = i;
      let match: RegExpExecArray | null;
      do { match = closing.exec(html); } while (match && match[1]!.toLowerCase() !== raw);
      i = match?.index ?? size;
      if (i > start) {
        const value = html.slice(start, i);
        yield { type: 'text', start, end: i, value: escapedRaw.has(raw) ? decodeEntities(value) : value };
      }
      raw = '';
      continue;
    }

    if (html[i] !== '<') {
      const next = html.indexOf('<', i + 1);
      i = next < 0 ? size : next;
      yield { type: 'text', start, end: i, value: decodeEntities(html.slice(start, i)) };
      continue;
    }

    if (html.startsWith('<!--', i) || html[i + 1] === '!' || html[i + 1] === '?') {
      const endMark = html.startsWith('<!--', i) ? '-->' : '>';
      const next = html.indexOf(endMark, i + (endMark === '-->' ? 4 : 2));
      i = next < 0 ? size : next + endMark.length;
      yield { type: 'skip', start, end: i };
      continue;
    }

    const endTag = html[i + 1] === '/';
    i += endTag ? 2 : 1;
    if (!letter.test(html[i] ?? '')) {
      yield { type: 'text', start, end: i, value: html.slice(start, i) };
      continue;
    }
    const nameStart = i;
    while (i < size && tagChar.test(html[i]!)) i++;
    const tag = html.slice(nameStart, i).toLowerCase();
    const attrs: Record<string, string> = Object.create(null);
    let selfClosing = false;
    while (i < size && html[i] !== '>' && html[i] !== '<') {
      const ch = html[i]!;
      if (ch === '/' && html[i + 1] === '>') {
        selfClosing = true;
        i++;
        break;
      }
      if (!nameChar.test(ch)) {
        i++;
        continue;
      }
      const keyStart = i++;
      while (i < size && nameChar.test(html[i]!)) i++;
      const key = html.slice(keyStart, i).toLowerCase();
      while (i < size && spaces.test(html[i]!)) i++;
      let value = '';
      if (html[i] === '=') {
        i++;
        while (i < size && spaces.test(html[i]!)) i++;
        const quote = html[i];
        if (quote === '"' || quote === "'") {
          const next = html.indexOf(quote, ++i);
          const until = next < 0 ? size : next;
          value = html.slice(i, until);
          i = next < 0 ? size : next + 1;
        } else {
          const from = i;
          while (i < size && html[i] !== '>' && html[i] !== '<' && !spaces.test(html[i]!)) i++;
          value = html.slice(from, i);
        }
      }
      if (!Object.prototype.hasOwnProperty.call(attrs, key)) attrs[key] = decodeEntities(value, true);
    }
    if (html[i] === '>') i++;
    if (endTag) yield { type: 'end', tag, start, end: i };
    else {
      if (!selfClosing && rawTags.has(tag)) raw = tag;
      yield { type: 'start', tag, attrs, selfClosing, start, end: i };
    }
  }
}

export interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: (Element | string)[];
  depth: number;
  start: number;
  innerStart: number;
  innerEnd: number;
  end: number;
}

export interface Document {
  root: Element;
  elements: Element[];
}

export const MAX_DEPTH = 96;
const blockStarts = new Set('address article aside blockquote div dl fieldset footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul'.split(' '));
const closeOn: Record<string, [string[], string[]]> = {
  li: [['li'], ['ol', 'ul']],
  dt: [['dt', 'dd'], ['dl']],
  dd: [['dt', 'dd'], ['dl']],
  option: [['option'], ['select', 'datalist']],
  a: [['a'], []],
  tr: [['tr'], ['table']],
  td: [['th', 'td'], ['tr', 'table']],
  th: [['th', 'td'], ['tr', 'table']],
  thead: [['thead', 'tbody', 'tfoot'], ['table']],
  tbody: [['thead', 'tbody', 'tfoot'], ['table']],
  tfoot: [['thead', 'tbody', 'tfoot'], ['table']],
};

export function parseHtml(html: string): Document {
  const root: Element = { tag: '', attrs: {}, children: [], depth: 0, start: 0, innerStart: 0, innerEnd: html.length, end: html.length };
  const result: Element[] = [];
  const stack = [root];
  let overflow = 0;
  function close(index: number, start: number, end: number) {
    while (stack.length > index) {
      const el = stack.pop()!;
      el.innerEnd = start;
      el.end = stack.length === index ? end : start;
    }
  }
  function find(tags: string[], boundaries: string[] = []) {
    for (let i = stack.length - 1; i > 0; i--) {
      const tag = stack[i]!.tag;
      if (boundaries.includes(tag)) break;
      if (tags.includes(tag)) return i;
    }
    return 0;
  }
  for (const token of tokenize(html)) {
    if (token.type === 'text') {
      stack[stack.length - 1]!.children.push(token.value);
    } else if (token.type === 'end') {
      if (overflow) {
        if (!voidTags.has(token.tag)) overflow--;
        continue;
      }
      const index = find([token.tag]);
      if (index) close(index, token.start, token.end);
    } else if (token.type === 'start') {
      const { tag, attrs, start, end, selfClosing } = token;
      const nesting = !selfClosing && !voidTags.has(tag);
      if (overflow || stack.length > MAX_DEPTH) {
        if (nesting) overflow++;
        continue;
      }
      const implied = Object.prototype.hasOwnProperty.call(closeOn, tag) ? closeOn[tag] : undefined;
      const index = implied ? find(...implied) : 0;
      if (index) close(index, start, start);
      if (blockStarts.has(tag)) {
        const p = find(['p'], ['table', 'td', 'th']);
        if (p) close(p, start, start);
      }
      const el = { tag, attrs, children: [], depth: stack.length, start, innerStart: end, innerEnd: end, end };
      stack[stack.length - 1]!.children.push(el);
      result.push(el);
      if (nesting) stack.push(el);
    }
  }
  close(1, html.length, html.length);
  return { root, elements: result };
}

export function* elements(el: Element): Generator<Element> {
  for (const child of el.children) {
    if (typeof child === 'string') continue;
    yield child;
    yield* elements(child);
  }
}

export function textContent(el: Element, skip?: (el: Element) => boolean): string {
  const out: string[] = [];
  function visit(node: Element) {
    for (const child of node.children) {
      if (typeof child === 'string') out.push(child);
      else if (!skip?.(child)) visit(child);
    }
  }
  visit(el);
  return out.join('');
}

export function hasClass(el: Element, name: string): boolean {
  return el.attrs.class?.split(/\s+/).includes(name) ?? false;
}
