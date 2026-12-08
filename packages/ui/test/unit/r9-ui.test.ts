// R9 前端审查（UI9-1、UI9-2、UI9-3）的纯逻辑复现与回归：撤销 / 同步提示随档案与学期切换、导入结果按契约 v1.4 的 written 计数、
// 整批作废（全部 stale）的同步结果不提示成功。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state, onScopeChange } from '../../src/app/context.ts';
import { syncOutcome } from '../../src/app/syncResult.ts';
import { importSummary } from '../../src/pages/more/logic.ts';
import type { AppState, ModuleId, ModuleStatus } from '../../src/types.ts';

const base = { demo: false, account: { username: 'zs' }, calendar: { termId: '2026-2027-1', termName: '', termStart: null, weeks: 18, source: 'school' } } as unknown as AppState;

test('UI9-1 档案或学期切换时回调（收起旧撤销提示）；换档案另报 profile=true（收起旧同步提示）；其他变化不回调', () => {
  state.value = base;
  const seen: boolean[] = [];
  const stop = onScopeChange(p => seen.push(p));
  state.value = { ...base, slots: [] } as AppState;
  assert.deepEqual(seen, [], '同档案同学期的其他变化不回调');
  state.value = { ...base, calendar: { ...base.calendar!, termId: '2026-2027-2' } };
  assert.deepEqual(seen, [false], '换学期');
  state.value = { ...state.value, account: null };
  assert.deepEqual(seen, [false, true], '退出登录 = 换档案');
  state.value = { ...state.value, demo: true };
  assert.deepEqual(seen, [false, true, true], '进入演示 = 换档案');
  stop();
});

const IDS: ModuleId[] = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'];
const sync = (f: (m: ModuleId) => ModuleStatus) => Object.fromEntries(IDS.map(m => [m, f(m)])) as Record<ModuleId, ModuleStatus>;

test('UI9-3 同步途中换了档案：核心把整批结果标成 stale，不能当成「同步完成」；只有部分 stale（学期未确认）仍按实际结果提示', () => {
  assert.equal(syncOutcome(sync(() => ({ status: 'stale', at: '2026-10-27T10:21:00' }))), null, '全部 stale：不提示');
  const some = syncOutcome(sync(m => (m === 'exams' ? { status: 'stale', at: 'x' } : { status: 'ok', at: 'x' })));
  assert.deepEqual(some && [some.kind, some.text], ['ok', '同步完成']);
});

test('UI9-2 导入结果：按 written（本次实际写入的各学期条数）判断写入成功，说明其中属于其他学期的条数', () => {
  const cur = '2026-2027-1', old = '2025-2026-2';
  // 只含其他学期：applied=0、issues 空，但已写入
  assert.deepEqual(importSummary({ applied: 0, issues: [], written: [{ term: old, count: 2 }] }, cur), { total: 2, other: 2, text: '已导入 2 项（其中 2 项属于其他学期）', title: '已导入 2 项（其中 2 项属于其他学期）' });
  assert.deepEqual(importSummary({ applied: 3, issues: [], written: [{ term: cur, count: 3 }] }, cur).text, '已导入 3 项课表修改', '全在当前学期：沿用原文案');
  assert.equal(importSummary({ applied: 2, issues: [], written: [{ term: cur, count: 2 }, { term: old, count: 1 }] }, cur).text, '已导入 3 项（其中 1 项属于其他学期）');
  // 部分导入：写入了 2 条，其中 1 条暂未生效（UI10-3：标题只说提示条数，原因看 issues 原文）
  const part = importSummary({ applied: 1, issues: ['不存在的课：教务课表里已找不到这门课，修改暂未生效'], written: [{ term: cur, count: 2 }] }, cur);
  assert.deepEqual([part.total, part.title, part.text], [2, '已导入 2 项，有 1 条提示', '已导入 2 项课表修改']);
  // written 为空数组：什么都没写
  assert.deepEqual([importSummary({ applied: 0, issues: ['x'], written: [] }, cur).total, importSummary({ applied: 0, issues: ['x'], written: [] }, cur).title], [0, '没有导入任何修改']);
  // 旧核心没有 written：退回 applied（只算当前学期）
  assert.deepEqual([importSummary({ applied: 1, issues: ['x'] }, cur).total, importSummary({ applied: 1, issues: ['x'] }, cur).title], [1, '已导入 1 项，有 1 条提示']);
  assert.equal(importSummary({ applied: 0, issues: [] }, cur).title, '没有导入任何修改');
  assert.equal(importSummary({ applied: 2, issues: [] }, cur).text, '已导入 2 项课表修改');
  // 还没有学期（未登录、没设开学日期）：'' 键就是当前学期
  assert.equal(importSummary({ applied: 1, issues: [], written: [{ term: '', count: 1 }] }, null).other, 0);
});
