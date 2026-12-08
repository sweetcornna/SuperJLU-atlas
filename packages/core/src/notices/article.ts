import { flatMap } from '../compat.ts';
import { decodeEntities, elements, hasClass, parseHtml, MAX_DEPTH, textContent, tokenize, voidTags } from '../html/index.ts';
import { upgradeSchoolUrl } from '../allowlist.ts';
import type { Document, Element, HtmlToken } from '../html/index.ts';

export interface Attachment { name: string; url: string }
export interface Article { html: string; text: string; attachments: Attachment[]; images: string[] }

const keep = new Set('p br strong b em i u ul ol li table thead tbody tr td th a img h1 h2 h3 h4 h5 h6 blockquote sub sup'.split(' '));
const drop = new Set('script style noscript iframe object embed form input button select textarea svg video audio head title meta link'.split(' '));
const block = new Set('div section article center dl dt dd hr'.split(' '));
const mapped = new Map(Object.entries({ h1: 'h3', h2: 'h3', h3: 'h4', h4: 'h4', h5: 'h4', h6: 'h4', b: 'strong', i: 'em' }));
const bodyClasses = ['v_news_content', '#vsb_content', 'content_font', 'wp_articlecontent', 'TRS_Editor',
  'article-content', 'article_content', 'news_content', 'newscontent', 'art-body', 'content-con',
  'detail-content', 'contentText', 'con', 'article'];

export function httpUrl(raw: string | undefined, base: string): URL | null {
  if (!raw?.trim()) return null;
  try {
    const u = new URL(raw.trim(), base);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
}

export function schoolHost(name: string): boolean {
  return name === 'jlu.edu.cn' || name.endsWith('.jlu.edu.cn');
}

function mediaUrl(raw: string | undefined, base: string): string {
  const u = httpUrl(raw, base);
  return u && (schoolHost(u.hostname) || u.hostname === new URL(base).hostname) ? upgradeSchoolUrl(u).href : '';
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

function safeStart(tag: string, attrs: Record<string, string>, base: string): string {
  if (tag === 'a') {
    const href = httpUrl(attrs.href?.trim() || base, base);
    return href ? `<a href="${escapeAttr(href.href)}" target="_blank" rel="noopener noreferrer">` : '<a>';
  }
  if (tag === 'img') {
    const src = mediaUrl(attrs.src, base);
    return src ? `<img src="${escapeAttr(src)}" alt="${escapeAttr(attrs.alt ?? '')}" loading="lazy">` : '';
  }
  if (tag === 'td' || tag === 'th') {
    const spans = flatMap(['colspan', 'rowspan'], k => {
      const value = attrs[k] ?? '';
      const n = Number(value);
      return /^\d+$/.test(value) && n > 1 && n <= 50 ? [` ${k}="${n}"`] : [];
    }).join('');
    return `<${tag}${spans}>`;
  }
  return `<${tag}>`;
}

function compact(s: string): string {
  const lines = s.replace(/[\u00a0\u3000]/g, ' ').replace(/[ \t]+/g, ' ').split('\n');
  s = lines.map((line, i) => {
    const start = i ? line.replace(/^\s+/, '') : line;
    return i < lines.length - 1 ? start.replace(/\s+$/, '') : start;
  }).join('\n').replace(/\n+/g, '\n');
  const empty = /<(p|strong|em|u|li|h3|h4|blockquote|sub|sup|a)>(?:\s|&nbsp;|<br>)*<\/\1>/g;
  for (let i = 0; i < 3; i++) s = s.replace(empty, '');
  const blockEnd = /<\/(?:p|ul|ol|li|table|tr|h3|h4|blockquote)>/y;
  return s.replace(/<br>(?:\s*<br>){2,}/g, '<br><br>')
    .replace(/<p>\s*(?:<br>\s*)+/g, '<p>').replace(/(?:<br>\s*)+<\/p>/g, '</p>')
    .replace(/(<(?:p|ul|ol|li|table|tr|h3|h4|blockquote)>)\s+/g, '$1')
    .replace(/\s+/g, (space, offset: number, input: string) => {
      blockEnd.lastIndex = offset + space.length;
      return blockEnd.test(input) ? '' : space;
    })
    .replace(/(<\/(?:p|ul|ol|li|table|tr|h3|h4|blockquote)>)\s*(?:<br>\s*)+/g, '$1\n')
    .replace(/(?:<br>\s*)+(<(?:p|ul|ol|li|table|tr|h3|h4|blockquote)>)/g, '\n$1')
    .trim().replace(/^(?:\s*<br>)+|(?:<br>\s*)+$/g, '').trim();
}

/** Rebuild only admitted tags and attributes. Unknown formatting keeps its text. */
export function cleanHtml(fragment: string, base: string): string {
  const out: string[] = [], open: string[] = [];
  const openCounts = new Map<string, number>();
  let dropping = 0, overflow = 0;
  // Keep the remapped heading/formatting closing behavior from v1.
  for (const token of tokenize(fragment.replace(/\r/g, ''))) {
    if (token.type === 'skip') continue;
    if (token.type === 'text') {
      if (!dropping) out.push(escapeText(token.value));
      continue;
    }
    const { tag, type } = token;
    if (drop.has(tag)) {
      if (!voidTags.has(tag)) {
        if (type === 'start' && !token.selfClosing) dropping++;
        else if (type === 'end' && dropping) dropping--;
      }
      continue;
    }
    if (dropping) continue;
    if (block.has(tag)) {
      out.push(type === 'start' ? '\n<br>' : '<br>\n');
      continue;
    }
    if (!keep.has(tag)) continue;
    const name = mapped.get(tag) ?? tag;
    if (!voidTags.has(name)) {
      if (type === 'end' && overflow) { overflow--; continue; }
      if (type === 'start' && open.length === MAX_DEPTH) { overflow++; continue; }
    }
    if (type === 'start') {
      out.push(safeStart(name, token.attrs, base));
      if (!voidTags.has(name)) {
        open.push(name);
        openCounts.set(name, (openCounts.get(name) ?? 0) + 1);
      }
    } else if (openCounts.get(name)) {
      for (let top = open.pop()!; ; top = open.pop()!) {
        openCounts.set(top, openCounts.get(top)! - 1);
        out.push(`</${top}>`);
        if (top === name) break;
      }
    }
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return compact(out.join(''));
}

export function htmlToText(html: string): string {
  const out: string[] = [];
  for (const t of tokenize(html)) {
    if (t.type === 'text') out.push(t.value);
    else if (t.type === 'start' && t.tag === 'br' || t.type === 'end' && /^(?:p|li|tr|h[1-6])$/.test(t.tag)) out.push('\n');
    else if (t.type === 'end' && (t.tag === 'td' || t.tag === 'th')) out.push(' ');
  }
  return out.join('').replace(/[\u00a0\u3000]/g, ' ').replace(/[ \t]+/g, ' ')
    .split('\n').map(x => x.trim()).filter(Boolean).join('\n');
}

const fileSuffix = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|wps|et|jpg|png)(?:$|[?#])/i;
export function mergeAttachments(...groups: Attachment[][]): Attachment[] {
  const unique = new Map<string, Attachment>();
  for (const entries of groups) for (const entry of entries) if (!unique.has(entry.url)) unique.set(entry.url, entry);
  return [...unique.values()];
}

export function attachmentLinks(each: Iterable<Element>, base: string): Attachment[] {
  const out: Attachment[] = [];
  for (const el of each) {
    if (el.tag !== 'a') continue;
    const href = el.attrs.href ?? '';
    if (!/download|attach/i.test(href) && !fileSuffix.test(href)) continue;
    const url = mediaUrl(href, base);
    if (!url) continue;
    const name = textContent(el).trim().replace(/^附件[【\[]|[】\]]$/g, '').trim() || '附件';
    out.push({ name, url });
  }
  return mergeAttachments(out);
}

function startImage(t: HtmlToken): string | undefined {
  return t.type === 'start' && t.tag === 'img' ? t.attrs.src : undefined;
}

export function imageLinks(html: string): string[] {
  const out = new Set<string>();
  for (const t of tokenize(html)) {
    const src = startImage(t);
    if (src) out.add(src);
  }
  return [...out];
}

export type BodyMatcher = (el: Element) => boolean;
export const byClass = (name: string): BodyMatcher => el => hasClass(el, name);
export const byId = (id: string): BodyMatcher => el => el.attrs.id === id;

export function extractArticle(source: string, base: string, document: Document = parseHtml(source), preferred: BodyMatcher[] = []): Article {
  const matchers = [...preferred, ...bodyClasses.map(name => name.startsWith('#') ? byId(name.slice(1)) : byClass(name))];
  for (const match of matchers) {
    const el = document.elements.find(match);
    if (!el) continue;
    const fragment = source.slice(el.innerStart, el.innerEnd);
    const html = cleanHtml(fragment, base);
    const text = htmlToText(html);
    const images = imageLinks(html);
    if (!text && !images.length) continue;
    return { html, text, images, attachments: mergeAttachments(attachmentLinks(elements(el), base), tailAttachments(source, document, base)) };
  }
  return { html: '', text: '', images: [], attachments: tailAttachments(source, document, base) };
}

function tailAttachments(source: string, document: Document, base: string): Attachment[] {
  const marker = source.indexOf('div_vote_id');
  return marker < 0 ? [] : attachmentLinks(document.elements.filter(e => e.start >= marker && e.start < marker + 20000), base);
}

// Old caches contain already-decoded text but may store relative attachment URLs.
export function legacyAttachment(a: Attachment, base: string): Attachment | null {
  const url = mediaUrl(decodeEntities(a.url), base);
  return url ? { name: a.name || '附件', url } : null;
}
