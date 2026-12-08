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
  const visible = [root];
  // Keep closing information for all open tags, but only build the bounded tree.
  const stack = [''];
  const previous = [0];
  const last = new Map<string, number>();
  function close(index: number, start: number, end: number) {
    while (stack.length > index) {
      const tag = stack.pop()!, prior = previous.pop()!;
      if (prior) last.set(tag, prior);
      else last.delete(tag);
      if (stack.length <= MAX_DEPTH) {
        const el = visible.pop()!;
        el.innerEnd = start;
        el.end = stack.length === index ? end : start;
      }
    }
  }
  function find(tags: string[], boundaries: string[] = []) {
    let index = 0, boundary = 0;
    for (const tag of tags) index = Math.max(index, last.get(tag) ?? 0);
    for (const tag of boundaries) boundary = Math.max(boundary, last.get(tag) ?? 0);
    return index > boundary ? index : 0;
  }
  for (const token of tokenize(html)) {
    if (token.type === 'text') {
      visible[visible.length - 1]!.children.push(token.value);
    } else if (token.type === 'end') {
      const index = last.get(token.tag);
      if (index) close(index, token.start, token.end);
    } else if (token.type === 'start') {
      const { tag, attrs, start, end, selfClosing } = token;
      const nesting = !selfClosing && !voidTags.has(tag);
      const implied = Object.prototype.hasOwnProperty.call(closeOn, tag) ? closeOn[tag] : undefined;
      const index = implied ? find(...implied) : 0;
      if (index) close(index, start, start);
      if (blockStarts.has(tag)) {
        const p = find(['p'], ['table', 'td', 'th']);
        if (p) close(p, start, start);
      }
      if (stack.length <= MAX_DEPTH) {
        const el: Element = { tag, attrs, children: [], depth: stack.length, start, innerStart: end, innerEnd: end, end };
        visible[visible.length - 1]!.children.push(el);
        result.push(el);
        if (nesting) visible.push(el);
      }
      if (nesting) {
        previous.push(last.get(tag) ?? 0);
        last.set(tag, stack.length);
        stack.push(tag);
      }
    }
  }
  close(1, html.length, html.length);
  return { root, elements: result };
}

export function* elements(el: Element, skip?: (el: Element) => boolean): Generator<Element> {
  const parents = [el], indexes = [0];
  while (parents.length) {
    const depth = parents.length - 1;
    const children = parents[depth]!.children;
    const index = indexes[depth]!;
    if (index === children.length) {
      parents.pop();
      indexes.pop();
      continue;
    }
    indexes[depth] = index + 1;
    const child = children[index]!;
    if (typeof child === 'string' || skip?.(child)) continue;
    yield child;
    if (child.children.length) {
      parents.push(child);
      indexes.push(0);
    }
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
