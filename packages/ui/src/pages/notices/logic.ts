// 通知页纯逻辑：筛选、时间文案、来源标签、频道增删排序（保序，对照 ui-B6）、频道分组搜索、附件类型、部分成功判断。
import type { NoticeItem, NoticeSource, Subscription } from '../../types.ts';
import { addDays } from '../../app/time.ts';

export type Filter = 'all' | 'unread' | 'matched' | `src:${string}`;
export interface Channel { id: NoticeSource; name: string; group: string }

export function applyFilter(items: NoticeItem[], f: Filter): NoticeItem[] {
  if (f === 'all') return items;
  if (f === 'unread') return items.filter(n => !n.read);
  if (f === 'matched') return items.filter(n => n.matched.length > 0);
  const src = f.slice(4);
  return items.filter(n => n.source === src);
}

/** 发布时间文案：今天 → 09:00；昨天 → 昨天 09:00；今年 → 10月25日；更早 → 2025-10-25；未知 → 空。publishedAt 为上海本地时间。 */
export function timeText(publishedAt: string | null, today: string): string {
  if (!publishedAt) return '';
  const date = publishedAt.slice(0, 10), hm = /T(\d\d:\d\d)/.exec(publishedAt)?.[1] ?? '';
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) return '';
  if (date === today) return hm || '今天';
  if (date === addDays(today, -1)) return hm ? '昨天 ' + hm : '昨天';
  if (date.slice(0, 4) === today.slice(0, 4)) return `${+date.slice(5, 7)}月${+date.slice(8, 10)}日`;
  return date;
}

/** 列表里的来源短名：校内 OA → OA；学院频道 → 名称里「·」之前的部分。 */
export function sourceLabel(src: NoticeSource, names: ReadonlyMap<string, string>): string {
  if (src === 'oa') return 'OA';
  const n = names.get(src);
  return n ? n.split('·')[0]! : '学院';
}

/** 勾选/取消一个频道：取消即移除；新勾选的追加到末尾。不重排已有顺序（ui-B6：v1 保存时把用户调好的顺序重置了）。 */
export function toggleChannel(list: readonly NoticeSource[], id: NoticeSource): NoticeSource[] {
  return list.includes(id) ? list.filter(x => x !== id) : [...list, id];
}
/** 上移 / 下移一个频道；越界时原样返回。 */
export function moveChannel(list: readonly NoticeSource[], id: NoticeSource, delta: -1 | 1): NoticeSource[] {
  const i = list.indexOf(id), j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** 按分组聚合频道（分组顺序 = 首次出现顺序），q 按名称/分组过滤（不区分大小写）。 */
export function groupChannels(all: readonly Channel[], q: string): { group: string; items: Channel[] }[] {
  const k = q.trim().toLowerCase();
  const out = new Map<string, Channel[]>();
  for (const c of all) {
    if (k && !(c.name + ' ' + c.group + ' ' + c.id).toLowerCase().includes(k)) continue;
    (out.get(c.group) ?? out.set(c.group, []).get(c.group)!).push(c);
  }
  return [...out].map(([group, items]) => ({ group, items }));
}

/** 附件扩展名徽标：XLSX / PDF …（取不到返回空）。 */
export function extOf(name: string): string {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name.trim());
  return m ? m[1]!.toUpperCase() : '';
}

/** 订阅的适用范围文案。 */
export function scopeText(s: Pick<Subscription, 'sources'>, names: ReadonlyMap<string, string>): string {
  if (s.sources === 'all') return '全部频道';
  if (!s.sources.length) return '无频道';
  const first = s.sources.slice(0, 2).map(x => (x === 'oa' ? '校内通知' : names.get(x) ?? x)).join('、');
  return s.sources.length > 2 ? `${first} 等 ${s.sources.length} 个频道` : first;
}

/** 刷新出错时是否属于"部分成功"：出错前后列表变了（取到了一部分）。 */
export function isPartial(beforeIds: readonly string[], after: readonly NoticeItem[]): boolean {
  if (after.length !== beforeIds.length) return after.length > 0;
  for (let i = 0; i < after.length; i++) if (after[i]!.id !== beforeIds[i]) return true;
  return false;
}
