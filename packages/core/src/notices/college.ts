import { matchAll } from '../compat.ts';
import { elements, hasClass, parseHtml, textContent } from '../html/index.ts';
import { upgradeSchoolUrl } from '../allowlist.ts';
import type { Element } from '../html/index.ts';
import { hashText } from '../timetable/index.ts';
import type { NoticeItem, NoticeSource } from '../api.ts';
import { ParseError } from '../internal.ts';
import { byClass, byId, extractArticle, httpUrl } from './article.ts';
import type { BodyMatcher, Article } from './article.ts';
import { collegeCatalog } from './catalog.ts';
import type { CollegeParser } from './catalog.ts';

interface CollegeChannel {
  id: `college:${string}`; name: string; group: string; url: string; parser: CollegeParser;
}

export const collegeChannels = new Map<NoticeSource, CollegeChannel>(
  collegeCatalog.map(([key, name, group, url, parser]) => {
    const id = `college:${key}` as const;
    return [id, { id, name, group, url, parser }];
  }),
);

const skipTitles = new Set(['查看详情', '查看详情+', '更多', '更多+', '查看更多', '查看更多+', 'more']);
const bodaArticle = /info\/(\d+)\/(\d+)\.htm$/i;
const contentArticle = /content_(\d+)\.html$/i;
const divliArticle = /\/(\d+)\.html$/i;
const plain = (s: string) => s.replace(/\s+/g, ' ').trim();
const listItem = (el: Element) => el.tag === 'li';
const hospitalItem = (el: Element) => el.tag === 'div' && hasClass(el, 'li');

function eyouId(href: string): string | undefined {
  let view = false;
  for (const param of matchAll(href, /[?&]c=View(?=&)|&aid=(\d+)/gi)) {
    if (param[1] === undefined) view = true;
    else if (view) return param[1];
  }
}

function dateOf(s: string): string | null {
  const d = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(s);
  return d ? `${d[1]}-${d[2]!.padStart(2, '0')}-${d[3]!.padStart(2, '0')}` : null;
}

const widgetDates = [
  /<strong>\s*(\d{1,2})\s*<\/strong>\s*(\d{4})[-/.](\d{1,2})/i,
  /<b>\s*(\d{1,2})\s*<\/b>\s*(?:<[^<>]+>\s*)?(?:\/\s*)?(\d{4})[-/.](\d{1,2})/i,
  /<p>\s*(\d{1,2})\s*<\/p>\s*<p>\s*(\d{4})[-/.](\d{1,2})/i,
];
function widgetDate(html: string): string | null {
  for (const pattern of widgetDates) {
    const m = pattern.exec(html);
    if (!m) continue;
    const d = Number(m[1]), y = Number(m[2]), month = Number(m[3]);
    if (d >= 1 && d <= 31 && y >= 1990 && y <= 2100 && month >= 1 && month <= 12) {
      return `${y}-${m[3]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    }
  }
  return null;
}

function find(el: Element, predicate: (child: Element) => boolean, skip?: (child: Element) => boolean): Element | undefined {
  for (const child of elements(el, skip)) if (predicate(child)) return child;
  return undefined;
}

function innerTitle(el: Element): string {
  const label = find(el, e => /^(span|p|div|h3)$/.test(e.tag) && (hasClass(e, 'tit') || hasClass(e, 'title')));
  const heading = find(el, e => e.tag === 'h3');
  const first = el.children.find(x => typeof x !== 'string' || x.trim());
  const index = typeof first === 'object' && first.tag === 'strong' && /^\d{1,3}$/.test(textContent(first).trim()) ? first : null;
  return (label && plain(textContent(label))) || (heading && plain(textContent(heading)))
    || plain(textContent(el, child => child === index));
}

function divliId(url: URL): string {
  const numeric = divliArticle.exec(url.pathname)?.[1];
  if (numeric) return numeric;
  url.hash = '';
  const href = url.href;
  return href.length <= 900 ? href : '~' + hashText(href) + '-' + hashText([...href].reverse().join(''));
}

/** Older hospital lists used a row number when a URL had no site-issued number. */
export function restoreCollegeIdentity(item: NoticeItem): NoticeItem {
  const channel = collegeChannels.get(item.source);
  if (channel?.parser !== 'divli') return item;
  const raw = httpUrl(item.url, channel.url);
  if (!raw || raw.hostname !== new URL(channel.url).hostname) return item;
  const url = upgradeSchoolUrl(raw);
  return { ...item, id: `${item.source.slice(8)}:${divliId(url)}`, url: url.href };
}

export function parseCollegeList(html: string, source: NoticeSource): NoticeItem[] {
  const channel = collegeChannels.get(source);
  if (!channel) throw new ParseError('college', '未知学院栏目');
  if (channel.parser === 'link') return [];
  const base = new URL(channel.url);
  const { elements: list } = parseHtml(html);
  const items: NoticeItem[] = [];
  const seen = new Set<string>();
  const articlePrefix = base.pathname.replace(/\/$/, '') + '/';
  function add(href: string | undefined, id: string | undefined, title: string, publishedAt: string | null) {
    const raw = httpUrl(href, channel!.url);
    if (!raw || raw.hostname !== base.hostname || !title) return;
    const url = upgradeSchoolUrl(raw);
    if (channel!.parser === 'divli') id = divliId(url);
    if (!id || seen.has(id)) return;
    if (channel!.parser === 'content' && !url.pathname.startsWith(articlePrefix)) return;
    seen.add(id);
    items.push({ id: `${source.slice(8)}:${id}`, source, title, publishedAt, url: url.href, dept: channel!.name,
      read: false, pinned: false, matched: [] });
  }
  for (let i = 0; i < list.length; i++) {
    const el = list[i]!;
    if (channel.parser === 'boda') {
      if (el.tag !== 'li') continue;
      // Each nested list item owns its links and date. Visit its subtree only for that item.
      const a = find(el, c => c.tag === 'a' && bodaArticle.test(c.attrs.href ?? ''), listItem);
      if (!a) continue;
      const match = bodaArticle.exec(a.attrs.href ?? '')!;
      const title = a.attrs.title?.trim() ?? innerTitle(a);
      const id = match[1] + '-' + match[2];
      if (!title || skipTitles.has(title) || seen.has(id)) continue;
      const date = dateOf(textContent(el, c => c.tag === 'a' || listItem(c)))
        ?? widgetDate(html.slice(a.innerStart, a.innerEnd)) ?? dateOf(plain(textContent(el, listItem)));
      add(a.attrs.href, id, title, date);
    } else if (channel.parser === 'divli') {
      if (!hospitalItem(el)) continue;
      const a = find(el, c => c.tag === 'a', hospitalItem);
      if (!a) continue;
      const p = find(a, c => hasClass(c, 'p'));
      const date = find(a, c => hasClass(c, 'y'));
      if (p) add(a.attrs.href, undefined, plain(textContent(p)), date ? dateOf(plain(textContent(date))) : null);
    } else {
      if (el.tag !== 'a') continue;
      const { href } = el.attrs;
      const eyou = channel.parser === 'eyou';
      const id = eyou ? eyouId(href ?? '') : contentArticle.exec(href ?? '')?.[1];
      if (!id) continue;
      const title = eyou ? plain(textContent(el)) : innerTitle(el);
      if (title.length < 4 || skipTitles.has(title)) continue;
      let next = i + 1;
      while (list[next] && list[next]!.start < el.end) next++;
      const span = list[next];
      const spanDate = span?.tag === 'span' && !html.slice(el.end, span.start).trim() ? dateOf(plain(textContent(span))) : null;
      const date = spanDate ?? (eyou ? null : widgetDate(html.slice(el.innerStart, el.innerEnd)) ?? dateOf(title));
      add(href, id, title, date);
      if (eyou && items.length >= 30) break; // v1 显示该站首页前 30 条。
    }
  }
  return items;
}

const hospitalBodies = new Map<string, BodyMatcher>([
  ['www.jdyy.cn', byId('articlecontent')],
  ['www.jdey.com.cn', byClass('contxt')],
  ['www.zrlyyy.com', el => el.tag === 'div' && el.attrs.class?.trim() === 'text'],
]);

export function parseCollegeDetail(html: string, url: string): Article {
  const host = new URL(url).hostname;
  if (host === 'www.zrlyyy.com') {
    const mark = html.indexOf('article_details1');
    if (mark >= 0) html = html.slice(mark);
  }
  const preferred = hospitalBodies.get(host);
  return extractArticle(html, url, undefined, preferred ? [preferred] : []);
}
