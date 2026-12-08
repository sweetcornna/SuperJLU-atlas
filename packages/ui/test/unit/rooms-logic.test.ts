import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_PERIODS, buildingsOf, dateText, dayRows, defaultPeriods, freeText, groupRooms, intersect, periodsText, presets, runs, toggleFav } from '../../src/pages/rooms/logic.ts';
import type { Room } from '../../src/types.ts';

const room = (id: string, o: Partial<Room> = {}): Room => ({ id, name: id, building: 'A', campusId: '01', seats: 60, type: '多媒体教室', ...o });

test('ui-B16：节次统一 1–14；多选拆成连续区间（13、14 节可查）', () => {
  assert.equal(ALL_PERIODS.length, 14);
  assert.deepEqual(runs([13, 14]), [[13, 14]]);
  assert.deepEqual(runs([5, 1, 2, 3, 13, 14, 3]), [[1, 3], [5, 5], [13, 14]]);
  assert.deepEqual(runs([0, 15, 2.5, 7]), [[7, 7]], '越界与非整数丢弃');
  assert.deepEqual(runs([]), []);
  assert.equal(periodsText([1, 2, 5, 13, 14]), '第 1–2、5、13–14 节');
  assert.equal(periodsText([]), '');
  assert.equal(presets([]).find(p => p.id === 'all')!.periods.length, 14);
  assert.equal(freeText([]), '全天空闲');
  assert.equal(freeText([1, 2, 14]), '第 3–13 节空闲');
  assert.equal(freeText(ALL_PERIODS), '全天占用');
});

test('多段查询取交集：教室须在每一段都空闲，保持第一段的顺序', () => {
  const a = [room('r1'), room('r2'), room('r3')], b = [room('r3'), room('r1')], c = [room('r1'), room('r3'), room('r9')];
  assert.deepEqual(intersect([a, b, c]).map(r => r.id), ['r1', 'r3']);
  assert.deepEqual(intersect([a]).map(r => r.id), ['r1', 'r2', 'r3']);
  assert.deepEqual(intersect([]), []);
  assert.deepEqual(intersect([a, []]), []);
});

test('ui-B3：收藏楼宇不设上限、去重、保持收藏顺序；收藏楼宇排在最前', () => {
  let favs: string[] = [];
  for (let i = 0; i < 80; i++) favs = toggleFav(favs, 'b' + i);
  assert.equal(favs.length, 80, 'v1 约 33–40 个后静默丢失');
  assert.equal(JSON.stringify(favs).length > 400, true);
  favs = toggleFav(favs, 'b3');
  assert.equal(favs.includes('b3'), false);
  assert.equal(toggleFav(['x', 'x'], 'y').length, 2, '去重');
  const meta = { campuses: [], types: [], buildings: [
    { id: 'a', name: '逸夫楼', campusId: '01' }, { id: 'b', name: '经信楼', campusId: '01' }, { id: 'c', name: '公教楼', campusId: '01' }, { id: 'd', name: '南岭楼', campusId: '03' },
  ] };
  assert.deepEqual(buildingsOf(meta, '01', ['b', 'd', 'a']).map(b => b.id), ['b', 'a', 'c'], '收藏按收藏顺序在前，其余按名称；只含本校区');
  const g = groupRooms([room('1', { building: '乙楼', name: '乙楼101' }), room('2', { building: '甲楼', name: '甲楼1001' }), room('3', { building: '甲楼', name: '甲楼201' })], new Set(['乙楼']));
  assert.deepEqual(g.map(x => [x.building, x.fav, x.rooms.map(r => r.name)]), [['乙楼', true, ['乙楼101']], ['甲楼', false, ['甲楼201', '甲楼1001']]], '楼内按数字自然排序');
  const s = groupRooms([room('1', { seats: 40 }), room('2', { seats: 120 }), room('3', { seats: null })], new Set(), 'seats');
  assert.deepEqual(s[0]!.rooms.map(r => r.id), ['2', '1', '3']);
});

test('日期文案、节次预设、默认节次', () => {
  assert.equal(dateText('2026-10-27', '2026-10-27'), '今天 周二');
  assert.equal(dateText('2026-10-28', '2026-10-27'), '明天 周三');
  assert.equal(dateText('2026-10-29', '2026-10-27'), '后天 周四');
  assert.equal(dateText('2026-11-01', '2026-10-27'), '11月1日 周日');
  assert.equal(dateText('2027-01-01', '2026-12-31'), '明天 周五', '跨年');
  const ps = [
    { n: 1, start: '08:00', end: '08:45' }, { n: 2, start: '08:55', end: '09:40' }, { n: 3, start: '10:00', end: '10:45' }, { n: 4, start: '10:55', end: '11:40' },
    { n: 5, start: '13:30', end: '14:15' }, { n: 6, start: '14:25', end: '15:10' }, { n: 7, start: '15:30', end: '16:15' }, { n: 8, start: '16:25', end: '17:10' },
    { n: 9, start: '18:30', end: '19:15' }, { n: 10, start: '19:25', end: '20:10' }, { n: 11, start: '20:20', end: '21:05' },
  ];
  const pre = Object.fromEntries(presets(ps).map(p => [p.id, p.periods]));
  assert.deepEqual(pre.am, [1, 2, 3, 4]);
  assert.deepEqual(pre.pm, [5, 6, 7, 8]);
  assert.deepEqual(pre.ev, [9, 10, 11, 12, 13, 14], '作息表只到 11 节时，12–14 节归入晚上');
  assert.deepEqual(defaultPeriods(ps, 10 * 60 + 20, true), [3, 4], '10:20 → 第 3 节起');
  assert.deepEqual(defaultPeriods(ps, 7 * 60, true), [1, 2]);
  assert.deepEqual(defaultPeriods(ps, 22 * 60, true), [1, 2], '过了最后一节');
  assert.deepEqual(defaultPeriods(ps, 10 * 60, false), [1, 2]);
  assert.deepEqual(defaultPeriods([], 600, true), [1, 2]);
});

test('全天视图行：名称取自已知结果，查不到显示编号；关注的教室排第一', () => {
  const names = new Map([['r2', room('r2', { name: '逸夫楼202', seats: 80 })]]);
  const rows = dayRows([{ roomId: 'r9', busy: [1] }, { roomId: 'r2', busy: [] }, { roomId: 'r1', busy: [2, 3] }], names, 'r1');
  assert.deepEqual(rows.map(r => [r.id, r.name, r.seats]), [['r1', 'r1', null], ['r2', '逸夫楼202', 80], ['r9', 'r9', null]]);
  assert.equal(rows[0]!.busy.has(3), true);
});
