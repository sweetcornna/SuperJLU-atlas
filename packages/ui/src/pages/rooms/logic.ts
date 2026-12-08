// 空教室页纯逻辑：节次多选 → 连续区间（核心 RoomQuery.periods 是 [起, 止]）、多区间结果取交集、按楼分组排序、
// 收藏楼宇（prefs.roomFavorites，对照 ui-B3）、日期与节次文案、节次预设（上午/下午/晚上）、全天视图行（1–14 节，对照 ui-B16）。
import type { Period, Room, RoomDay, RoomMeta } from '../../types.ts';
import { addDays } from '../../app/time.ts';

export const ALL_PERIODS: readonly number[] = Array.from({ length: 14 }, (_, i) => i + 1);
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

/** 选中的节次（任意顺序、可重复）→ 升序连续区间：[1,2,5] → [[1,2],[5,5]]。越界值丢弃。 */
export function runs(periods: readonly number[]): [number, number][] {
  const xs = [...new Set(periods)].filter(p => Number.isInteger(p) && p >= 1 && p <= 14).sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const p of xs) {
    const last = out[out.length - 1];
    if (last && p === last[1] + 1) last[1] = p; else out.push([p, p]);
  }
  return out;
}

/** "第 1–2、5 节"；空 → ""。 */
export function periodsText(periods: readonly number[]): string {
  const r = runs(periods);
  return r.length ? '第 ' + r.map(([a, b]) => (a === b ? String(a) : `${a}–${b}`)).join('、') + ' 节' : '';
}

/** 多个区间分别查询后取交集（教室要在每一段都空闲）；保持第一段结果的顺序与对象。 */
export function intersect(lists: readonly Room[][]): Room[] {
  if (!lists.length) return [];
  const rest = lists.slice(1).map(l => new Set(l.map(r => r.id)));
  return lists[0]!.filter(r => rest.every(s => s.has(r.id)));
}

const natural = new Intl.Collator('zh-CN', { numeric: true });
export type RoomSort = 'building' | 'seats';
/** 按楼分组：收藏楼宇在前，其余按楼名；楼内按教室名自然排序（seats：座位多的在前）。 */
export function groupRooms(rooms: readonly Room[], favNames: ReadonlySet<string>, sort: RoomSort = 'building'): { building: string; fav: boolean; rooms: Room[] }[] {
  const m = new Map<string, Room[]>();
  for (const r of rooms) (m.get(r.building) ?? m.set(r.building, []).get(r.building)!).push(r);
  const byRoom = sort === 'seats'
    ? (a: Room, b: Room) => (b.seats ?? -1) - (a.seats ?? -1) || natural.compare(a.name, b.name)
    : (a: Room, b: Room) => natural.compare(a.name, b.name);
  return [...m].map(([building, rs]) => ({ building, fav: favNames.has(building), rooms: rs.sort(byRoom) }))
    .sort((a, b) => Number(b.fav) - Number(a.fav) || natural.compare(a.building, b.building));
}

/** 收藏开关：已有则移除，否则追加到末尾（去重，不设数量上限——ui-B3：v1 超过约 33–40 个后静默丢失）。 */
export function toggleFav(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter(x => x !== id) : [...new Set([...list, id])];
}

/** 校区内的楼宇：收藏的在前（按收藏顺序），其余按名称。 */
export function buildingsOf(meta: RoomMeta, campusId: string, favs: readonly string[]): RoomMeta['buildings'] {
  const bs = meta.buildings.filter(b => b.campusId === campusId);
  const fi = (id: string) => { const i = favs.indexOf(id); return i < 0 ? Infinity : i; };
  return bs.sort((a, b) => fi(a.id) - fi(b.id) || natural.compare(a.name, b.name));
}

/** 日期文案：今天 / 明天 / 后天 / 10月30日，附星期。date、today 为 YYYY-MM-DD（上海）。 */
export function dateText(date: string, today: string): string {
  const d = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return date;
  const wk = '周' + WEEK[d.getUTCDay()];
  const rel = date === today ? '今天' : date === addDays(today, 1) ? '明天' : date === addDays(today, 2) ? '后天' : `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
  return rel + ' ' + wk;
}

/** 节次预设：有作息表时按开始时间划分（<12:00 上午，<18:00 下午，其余晚上）；否则 1–4 / 5–8 / 9–14。 */
export function presets(periods: readonly Period[]): { id: string; label: string; periods: number[] }[] {
  const known = periods.filter(p => p.n >= 1 && p.n <= 14 && /^\d\d:\d\d$/.test(p.start));
  const bucket = (f: (p: Period) => boolean, fb: number[]) => { const xs = known.filter(f).map(p => p.n); return xs.length ? xs : fb; };
  const am = bucket(p => p.start < '12:00', [1, 2, 3, 4]);
  const pm = bucket(p => p.start >= '12:00' && p.start < '18:00', [5, 6, 7, 8]);
  const ev = known.length ? [...known.filter(p => p.start >= '18:00').map(p => p.n), ...ALL_PERIODS.filter(n => n > Math.max(...known.map(p => p.n)))] : [9, 10, 11, 12, 13, 14];
  return [
    { id: 'am', label: '上午', periods: am },
    { id: 'pm', label: '下午', periods: pm },
    { id: 'ev', label: '晚上', periods: ev.length ? ev : [9, 10, 11, 12, 13, 14] },
    { id: 'all', label: '全天', periods: [...ALL_PERIODS] },
  ];
}

/** 默认节次：查今天时取"下一节开始的那一节"起两节；已过最后一节或没有作息表 → 第 1–2 节。nowMin 为上海当天分钟数。 */
export function defaultPeriods(periods: readonly Period[], nowMin: number, isToday: boolean): number[] {
  if (!isToday) return [1, 2];
  const toMin = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
  const next = periods.filter(p => p.n <= 14 && /^\d\d:\d\d$/.test(p.end)).sort((a, b) => a.n - b.n).find(p => toMin(p.end) > nowMin);
  if (!next) return [1, 2];
  return next.n >= 14 ? [14] : [next.n, next.n + 1];
}

/** 空闲区间文案：busy=[3,4] → "第 1–2、5–14 节空闲"；全空 → "全天空闲"。 */
export function freeText(busy: readonly number[]): string {
  const b = new Set(busy);
  const free = ALL_PERIODS.filter(p => !b.has(p));
  if (!free.length) return '全天占用';
  if (free.length === 14) return '全天空闲';
  return periodsText(free) + '空闲';
}

/** 全天视图的行：名称取自查询结果（RoomDay 只有 roomId），focus 的教室排第一，其余按名称。 */
export function dayRows(day: readonly RoomDay[], names: ReadonlyMap<string, Room>, focus?: string): { id: string; name: string; seats: number | null; busy: Set<number> }[] {
  return day.map(d => ({ id: d.roomId, name: names.get(d.roomId)?.name ?? d.roomId, seats: names.get(d.roomId)?.seats ?? null, busy: new Set(d.busy) }))
    .sort((a, b) => Number(b.id === focus) - Number(a.id === focus) || natural.compare(a.name, b.name));
}
