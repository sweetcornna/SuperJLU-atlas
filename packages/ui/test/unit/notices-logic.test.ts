import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFilter, extOf, groupChannels, isPartial, moveChannel, scopeText, sourceLabel, timeText, toggleChannel } from '../../src/pages/notices/logic.ts';
import type { NoticeItem } from '../../src/types.ts';

const n = (id: string, o: Partial<NoticeItem> = {}): NoticeItem => ({ id, source: 'oa', title: 't' + id, dept: 'd', publishedAt: null, pinned: false, url: '', read: false, matched: [], ...o });

test('ui-B6：勾选频道追加到末尾、取消只移除，用户调好的顺序不被重置为「OA + 目录顺序」', () => {
  const user = ['oa', 'college:phy', 'college:cs'] as const; // 用户已把物理调到计算机前面（目录顺序是 cs < math < phy）
  assert.deepEqual(toggleChannel([...user], 'college:math'), ['oa', 'college:phy', 'college:cs', 'college:math']);
  assert.deepEqual(toggleChannel([...user], 'college:phy'), ['oa', 'college:cs']);
  assert.deepEqual(toggleChannel(['college:cs', 'oa'], 'college:phy'), ['college:cs', 'oa', 'college:phy'], 'OA 也不强制排第一');
  assert.deepEqual(moveChannel([...user], 'college:cs', -1), ['oa', 'college:cs', 'college:phy']);
  assert.deepEqual(moveChannel([...user], 'oa', -1), [...user], '越界不变');
  assert.deepEqual(moveChannel([...user], 'college:cs', 1), [...user]);
  assert.deepEqual(moveChannel([...user], 'college:x', 1), [...user], '不存在不变');
});

test('筛选：全部 / 未读 / 订阅命中 / 来源', () => {
  const xs = [n('a'), n('b', { read: true }), n('c', { matched: ['s1'], source: 'college:cs' })];
  assert.deepEqual(applyFilter(xs, 'all').map(x => x.id), ['a', 'b', 'c']);
  assert.deepEqual(applyFilter(xs, 'unread').map(x => x.id), ['a', 'c']);
  assert.deepEqual(applyFilter(xs, 'matched').map(x => x.id), ['c']);
  assert.deepEqual(applyFilter(xs, 'src:college:cs').map(x => x.id), ['c']);
  assert.deepEqual(applyFilter(xs, 'src:oa').map(x => x.id), ['a', 'b']);
});

test('发布时间文案：今天 / 昨天（跨月、跨年）/ 今年 / 往年 / 缺失与非法', () => {
  assert.equal(timeText('2026-10-27T08:10', '2026-10-27'), '08:10');
  assert.equal(timeText('2026-10-27', '2026-10-27'), '今天');
  assert.equal(timeText('2026-10-26T14:30', '2026-10-27'), '昨天 14:30');
  assert.equal(timeText('2026-09-30T09:00', '2026-10-01'), '昨天 09:00');
  assert.equal(timeText('2025-12-31T23:59', '2026-01-01'), '昨天 23:59');
  assert.equal(timeText('2026-01-05T10:00', '2026-10-27'), '1月5日');
  assert.equal(timeText('2025-10-25T10:00', '2026-10-27'), '2025-10-25');
  assert.equal(timeText(null, '2026-10-27'), '');
  assert.equal(timeText('昨天', '2026-10-27'), '');
});

test('来源短名、附件类型、订阅范围文案', () => {
  const names = new Map([['college:cs', '计算机学院·学院通知'], ['college:math', '数学学院']]);
  assert.equal(sourceLabel('oa', names), 'OA');
  assert.equal(sourceLabel('college:cs', names), '计算机学院');
  assert.equal(sourceLabel('college:math', names), '数学学院');
  assert.equal(sourceLabel('college:zz', names), '学院');
  assert.equal(extOf('附件1：时间安排表.xlsx'), 'XLSX');
  assert.equal(extOf('报名表.PDF '), 'PDF');
  assert.equal(extOf('没有扩展名'), '');
  assert.equal(scopeText({ sources: 'all' }, names), '全部频道');
  assert.equal(scopeText({ sources: ['oa', 'college:cs'] }, names), '校内通知、计算机学院·学院通知');
  assert.equal(scopeText({ sources: ['oa', 'college:cs', 'college:math'] }, names), '校内通知、计算机学院·学院通知 等 3 个频道');
  assert.equal(scopeText({ sources: [] }, names), '无频道');
});

test('频道分组与搜索：分组保持首次出现顺序；按名称/分组/id 过滤', () => {
  const all = [
    { id: 'oa' as const, name: '校内通知', group: '学校' },
    { id: 'college:cs' as const, name: '计算机学院', group: '理工' },
    { id: 'college:art' as const, name: '艺术学院', group: '人文' },
    { id: 'college:math' as const, name: '数学学院', group: '理工' },
  ];
  assert.deepEqual(groupChannels(all, '').map(g => [g.group, g.items.length]), [['学校', 1], ['理工', 2], ['人文', 1]]);
  assert.deepEqual(groupChannels(all, '数学').map(g => g.items.map(c => c.id)), [['college:math']]);
  assert.deepEqual(groupChannels(all, '理工').flatMap(g => g.items.map(c => c.id)), ['college:cs', 'college:math']);
  assert.deepEqual(groupChannels(all, 'ART').flatMap(g => g.items.map(c => c.id)), ['college:art']);
  assert.deepEqual(groupChannels(all, '不存在'), []);
});

test('部分成功判断：出错后列表变了才算部分成功', () => {
  const before = ['a', 'b'];
  assert.equal(isPartial(before, [n('a'), n('b')]), false);
  assert.equal(isPartial(before, [n('a'), n('b'), n('c')]), true);
  assert.equal(isPartial(before, [n('a'), n('c')]), true);
  assert.equal(isPartial([], []), false);
  assert.equal(isPartial(before, []), false, '清空不是部分成功');
});
