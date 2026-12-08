import type { NoticeChannel, NoticeItem, NoticeQuery, SuperJLU } from '../api.ts';
import { ParseError } from '../internal.ts';
import { collegeCatalog } from './catalog.ts';

export const schoolChannel = '179577';
export const noticeSource = (id: NoticeChannel) => id.startsWith('oa:') ? 'oa' : id;
export const canonicalChannel = (id: NoticeChannel) => id === 'oa:' + schoolChannel ? 'oa' : id;
export const oaChannel = (id: NoticeChannel) => id === 'oa' ? schoolChannel : id.slice(3);
export const noticeChannels = (): ReturnType<SuperJLU['notices']['channels']> => [
  { id: 'oa', name: '校内通知', group: '学校' },
  ...collegeCatalog.map(([key, name, group]) => ({ id: `college:${key}` as const, name, group })),
];
export const noticeCatalog = (names?: Record<string, string>): { id: NoticeChannel; name: string; group: string }[] => [
  ...noticeChannels(), ...Object.entries(names ?? {}).filter(([id]) => id !== schoolChannel)
    .map(([id, name]) => ({ id: `oa:${id}` as const, name, group: '学校' })),
];

export function resolveNoticeChannel(app: SuperJLU, selection: string, collegeOnly = false): NoticeChannel {
  if (!collegeOnly) {
    if (!selection || selection === 'oa' || selection === '校内通知' || selection === schoolChannel || selection === 'oa:' + schoolChannel) return 'oa';
    if (/^(?:oa:)?\d+$/.test(selection)) return `oa:${selection.replace(/^oa:/, '')}`;
  }
  const channels = (app.notices.catalog?.() ?? app.notices.channels()).filter(c => !collegeOnly || c.id.startsWith('college:'));
  const exact = channels.find(c => c.id === selection || c.id === 'college:' + selection || c.name === selection);
  const matches = exact ? [exact] : channels.filter(c => c.name.includes(selection));
  if (!selection || matches.length !== 1) throw new ParseError('notice.channel', '未找到唯一栏目，请先查看栏目列表。');
  return matches[0]!.id;
}

export const noticeMatchesText = (item: NoticeItem, query: string) => !query || item.title.includes(query) || item.dept.includes(query);

export async function queryNotices(app: SuperJLU, query: NoticeQuery) {
  if (app.notices.list) return app.notices.list(query);
  if (query.refresh || query.more) await app.notices.refresh({ more: query.more });
  return app.notices.search(query.keyword ?? '').filter(item => item.source === noticeSource(query.channel));
}

export function splitSubscriptionTerms(value: string) {
  return [...new Set(value.split(/[,，]/).map(part => part.trim()).filter(Boolean))];
}
