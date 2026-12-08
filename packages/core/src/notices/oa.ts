import { parseHtml, textContent, tokenize } from '../html/index.ts';
import { isSchoolHost, upgradeSchoolUrl } from '../allowlist.ts';
import { isCasLogin } from '../net/sites.ts';
import { hasLoginForm } from '../net/login-page.ts';
import { encodeBase64 } from '../network/public-http.ts';
import { attachmentLinks, byClass, cleanHtml, extractArticle, htmlToText, httpUrl, imageLinks, mergeAttachments } from './article.ts';
import type { Article, Attachment } from './article.ts';

export const OA_BASE = 'https://oa.jlu.edu.cn/defaultroot/';
export const OA_CHANNEL = '179577';
export const OA_LIST = OA_BASE + 'PortalInformation!jldxList.action';
export const OA_DETAIL = OA_BASE + 'PortalInformation!getInformation.action';
const OA_DOWNLOAD = OA_BASE + 'rd/download/attachdownload.jsp';

const oaOrigin = new URL(OA_BASE);
const oaHost = oaOrigin.hostname;
const oaDownloadPath = new URL(OA_DOWNLOAD).pathname;
const encodedSeparator = /[;\\]|%(?:00|2f|3b|3f|5c|25)/i;
const pad = (n: number | string) => String(n).padStart(2, '0');
const DAY_MS = 86_400_000;
const dateOf = (date: Date) => date.toISOString().slice(0, 10);
export const shanghaiTime = (now: Date) => new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 19);

function validatedTime(date: string, hour?: string, minute?: string, second?: string): string | null {
  const ms = Date.parse(date);
  if (!Number.isFinite(ms) || dateOf(new Date(ms)) !== date ||
      Number(hour ?? 0) > 23 || Number(minute ?? 0) > 59 || Number(second ?? 0) > 59) return null;
  return hour === undefined ? date : `${date}T${pad(hour)}:${minute}`;
}

export function parseOaTime(input: string, now: Date): string | null {
  const value = input.replace(/\s+/g, ' ').trim();
  const absolute = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s*(?:T?(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  if (absolute) return validatedTime(`${absolute[1]}-${pad(absolute[2]!)}-${pad(absolute[3]!)}`, absolute[4], absolute[5], absolute[6]);

  const cn = new Date(now.getTime() + 8 * 3_600_000);
  const relative = /^(今天|昨天|前天)\s*(?:(\d{1,2}):(\d{2}))?$/.exec(value);
  if (relative) {
    const days = ['今天', '昨天', '前天'].indexOf(relative[1]!);
    return validatedTime(dateOf(new Date(cn.getTime() - days * DAY_MS)), relative[2], relative[3]);
  }

  const short = /^(\d{1,2})[-/月](\d{1,2})日?\s*(?:(\d{1,2}):(\d{2}))?$/.exec(value);
  if (!short) return null;
  const monthDay = `${pad(short[1]!)}-${pad(short[2]!)}`;
  const year = cn.getUTCFullYear() - Number(monthDay > dateOf(cn).slice(5));
  return validatedTime(`${year}-${monthDay}`, short[3], short[4]);
}

export function cachedOaTime(input: string, fetchedAt?: string): string | null {
  if (!input || /^(?:今天|昨天|前天)/.test(input.trim())) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(input)) return parseOaTime(input, new Date(0));
  if (!fetchedAt) return null;
  const date = new Date(/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(fetchedAt)
    ? fetchedAt : fetchedAt.replace(' ', 'T') + (fetchedAt.length === 10 ? 'T00:00:00' : '') + '+08:00');
  return Number.isFinite(date.getTime()) ? parseOaTime(input, date) : null;
}

export function safeOaUrl(raw: string | undefined): string {
  const url = httpUrl(raw, OA_BASE);
  return url?.hostname === oaHost ? upgradeSchoolUrl(url).href : '';
}

export function oaDetailUrl(id: string, channel: string): string {
  return /^\d+$/.test(id) && /^\d+$/.test(channel) ? `${OA_DETAIL}?id=${id}&channelId=${channel}` : '';
}

export function oaNeedsLogin(url: URL, html = ''): boolean {
  const head = html.slice(0, 8192);
  if (isCasLogin(url)) return true;
  if (isSchoolHost(url.hostname) && /(^|\.)authserver\.|\/authserver(?:$|\/)/i.test(url.hostname + url.pathname)) return true;
  return url.hostname === oaHost && (/\/login\.jsp(?:$|\/)|\/CasLogin!login\.action$/i.test(url.pathname) ||
    !head.includes('font14') && hasLoginForm(head));
}

export function isOaImage(url: URL): boolean {
  return /^\/defaultroot\/(?:upload|images|rd)\//i.test(url.pathname) &&
    /\.(?:png|jpe?g|gif|bmp|webp)$/i.test(url.pathname) && !encodedSeparator.test(url.pathname);
}

export function safeOaAttachment(raw: string): string {
  const target = safeOaUrl(raw);
  if (!target) return '';
  const url = new URL(target);
  if (url.origin !== oaOrigin.origin || encodedSeparator.test(url.pathname)) return '';
  return url.pathname === oaDownloadPath ||
    /^\/defaultroot\/.+\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|wps|et|jpe?g|png)$/i.test(url.pathname) ? target : '';
}

export interface OaRow {
  id: string; title: string; dept: string; publishedAt: string | null; pinned: boolean; channel: string; url: string;
}

export function parseOaList(source: string, now: Date): { items: OaRow[]; channels: Record<string, string>; totalPages: number | null } {
  const items: OaRow[] = [];
  const channels: Record<string, string> = {};
  const pageCount = /共\s*(\d+)\s*页/.exec(source);
  let maxPage = 0;
  let current: OaRow | undefined;
  let dateFound = false;
  let titleEnd = 0;
  for (const el of parseHtml(source).elements) {
    if (el.tag === 'a') {
      const href = el.attrs.href ?? '';
      const channel = /[?&]channelId=(\d+)/.exec(href)?.[1] ?? '';
      const page = /[?&]startPage=(\d+)/.exec(href)?.[1];
      if (page) maxPage = Math.max(maxPage, Number(page));
      if (channel && href.includes('jldxList')) {
        const name = textContent(el).replace(/\s+/g, '');
        if (name && name.length <= 20) channels[channel] ??= name;
      }
      if (el.attrs.class?.includes('font14') && href.includes('getInformation')) {
        const id = /[?&]id=(\d+)/.exec(href)?.[1] ?? '';
        const title = textContent(el).replace(/\s+/g, ' ').trim();
        const pin = /^\[?置顶\]?\s*/.exec(title)?.[0];
        current = { id, title: pin ? title.slice(pin.length) : title, dept: '', channel,
          pinned: Boolean(pin), publishedAt: null, url: safeOaUrl(href) };
        dateFound = false;
        titleEnd = el.end;
        items.push(current);
      } else if (current && !current.dept) current.dept = textContent(el).trim();
    } else if (el.tag === 'span' && current && !dateFound) {
      // A span nested in the title is visited after the anchor itself.
      if (el.start < titleEnd) continue;
      const date = textContent(el).trim();
      if (date) {
        dateFound = true;
        current.publishedAt = parseOaTime(date, now);
      }
    }
  }
  return { items, channels, totalPages: pageCount ? Number(pageCount[1]) : maxPage || null };
}

const wrap76 = (s: string) => s.match(/.{1,76}/g)?.join('\n') ?? '';

export function oaAttachmentUrl(saveName: string, title: string, id: string): string {
  const encoder = new TextEncoder();
  const whir = (s: string) => wrap76(encodeBase64(encoder.encode(s)));
  const token = whir(whir(whir(`${saveName}@${title}@${id}`) + 'whir')).replace(/\n/g, '');
  return OA_DOWNLOAD + '?res=' + encodeURIComponent(token);
}

export function parseOaDetail(source: string): Article & { title: string; timeDept: string } {
  const document = parseHtml(source);
  const elClass = (name: string) => document.elements.find(byClass(name));
  const scoped = elClass('content_font');
  let body = extractArticle(source, OA_BASE, document, [byClass('content_font')]);
  if (!body.html && scoped) {
    const stop = document.elements.find(e => e.start >= scoped.innerEnd &&
      (e.tag === 'body' || e.tag === 'div' && /fujian|attach|bottom/.test(e.attrs.class ?? '')
        || e.tag === 'a' && /attachdownload/.test(e.attrs.href ?? '')));
    const html = cleanHtml(source.slice(scoped.innerStart, stop?.start), OA_BASE);
    body = { ...body, html, text: htmlToText(html), images: imageLinks(html) };
  }
  const id = /\bvar\s+informationId\s*=\s*['"](\d+)['"]/.exec(source)?.[1];
  const spans: Attachment[] = [];
  if (id) {
    const seen = new Set<string>();
    for (const e of document.elements) {
      const saveName = e.attrs.id;
      if (e.tag !== 'span' || !saveName || seen.has(saveName) || !e.attrs.onclick?.includes('downloadthis(this)')) continue;
      seen.add(saveName);
      const title = e.attrs.title?.trim() ?? '';
      spans.push({ name: title || '附件', url: oaAttachmentUrl(saveName, title, id) });
    }
  }
  function summary(name: string) {
    const element = elClass(name);
    if (!element) return '';
    const raw = source.slice(element.innerStart, element.innerEnd);
    const out: string[] = [];
    for (const t of tokenize(raw)) if (t.type === 'text') out.push(raw.slice(t.start, t.end));
    return out.join('').trim();
  }
  return { ...body, title: summary('content_t'), timeDept: summary('content_time'),
    attachments: mergeAttachments(body.attachments, attachmentLinks(document.elements, OA_BASE), spans) };
}
