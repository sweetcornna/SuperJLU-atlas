// R8 前端审查（UI8-3/4/6、macOS 指南）的纯逻辑复现与回归：只选必修按课程性质、同步结果按模块判定与侧栏成功时间、
// 「更多」的待考数随时钟、macOS 只有菜单栏入口。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGrades } from '../../../core/src/grades/index.ts';
import { isRequired } from '../../src/pages/grades/logic.ts';
import { lastSuccess, syncOutcome } from '../../src/app/syncResult.ts';
import { pendingExams } from '../../src/pages/exams/logic.ts';
import { widgetGuide } from '../../src/pages/more/logic.ts';
import type { Exam, ModuleId, ModuleStatus } from '../../src/types.ts';

test('UI8-3 只选必修：按课程性质判断，教务成绩的 category 是课程类别（理论课 / 实验课）', () => {
  // 与 core/jwxt/rows.ts 一致：nature 来自 KCXZ（课程性质），category 来自 KCLB（课程类别）
  const gs = makeGrades([
    { term: '2025-2026-1', name: '高等数学', credit: 5, scoreText: '90', nature: '必修', category: '理论课' },
    { term: '2025-2026-1', name: '大学物理实验', credit: 1, scoreText: '85', nature: '公共必修', category: '实验课' },
    { term: '2025-2026-1', name: '电影鉴赏', credit: 2, scoreText: '88', nature: '选修', category: '理论课' },
    { term: '2025-2026-1', name: '数据库实践', credit: 1, scoreText: '良好', nature: '限定选修', category: '实验课' },
    { term: '2025-2026-1', name: '劳动教育', credit: 1, scoreText: '通过', nature: '非必修', category: '实践课' },
  ]);
  assert.deepEqual(gs.map(g => g.category), ['理论课', '实验课', '理论课', '实验课', '实践课'], '前提：category 不是「必修」');
  assert.deepEqual(gs.map(isRequired), [true, true, false, false, false]);
});

const IDS: ModuleId[] = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'];
const sync = (f: (m: ModuleId) => ModuleStatus) => Object.fromEntries(IDS.map(m => [m, f(m)])) as Record<ModuleId, ModuleStatus>;
const ok = (at: string): ModuleStatus => ({ status: 'ok', at });
const offline = (at: string): ModuleStatus => ({ status: 'error', at, error: { code: 'offline', message: '网络不可用，请检查网络连接' } });

test('UI8-4 离线时 10 个模块全部 error/offline：提示同步失败与原因，不说「同步完成」', () => {
  const o = syncOutcome(sync(() => offline('2026-10-27T10:20:00')));
  assert.equal(o.kind, 'error');
  assert.match(o.text, /^同步失败：网络不可用/);
  assert.doesNotMatch(o.text, /同步完成/);
});

test('UI8-4 部分模块失败：说出哪几项没有更新及原因；全部成功（含学期未确认的 stale）才是「同步完成」', () => {
  const down: ModuleStatus = { status: 'error', at: 'x', error: { code: 'school-down', message: '教务暂时无法访问' } };
  const p = syncOutcome(sync(m => (m === 'grades' || m === 'exams' ? down : ok('x'))));
  assert.equal(p.kind, 'partial');
  assert.match(p.text, /成绩、考试/);
  assert.match(p.text, /教务暂时无法访问/);
  const all = syncOutcome(sync(m => (m === 'exams' ? { status: 'stale', at: 'x', error: { code: 'school-down', message: '当前学期未确认，已按上次学期刷新' } } : ok('x'))));
  assert.deepEqual([all.kind, all.text], ['ok', '同步完成']);
});

test('UI8-4 侧栏时间只记成功：失败模块的 at 是失败时刻，不当作同步时间；之后全部失败仍保留上次成功时间；换账号重新算', () => {
  let m = lastSuccess(null, 'zs', sync(() => ok('2026-10-27T07:42:00')));
  assert.equal(m.at, '2026-10-27T07:42:00');
  m = lastSuccess(m, 'zs', sync(() => offline('2026-10-27T10:20:00')));
  assert.equal(m.at, '2026-10-27T07:42:00', '离线同步失败后仍显示 07:42');
  m = lastSuccess(m, 'zs', sync(x => (x === 'grades' ? ok('2026-10-27T10:25:00') : offline('2026-10-27T10:25:00'))));
  assert.equal(m.at, '2026-10-27T10:25:00', '有模块成功就更新');
  assert.equal(lastSuccess(m, 'ls', sync(() => offline('2026-10-27T10:30:00'))).at, null, '换账号不沿用上一个账号的时间');
  assert.equal(lastSuccess(null, 'zs', sync(() => offline('2026-10-27T07:42:00'))).at, null, '重启后只有失败记录：没有已知的成功时间');
});

const X = (o: Partial<Exam>): Exam => ({ id: 'x', name: '数据结构', date: '2026-11-03', start: '2026-11-03T08:00', end: '2026-11-03T10:00', place: '逸夫楼A101', status: 'upcoming', ...o });
const at = (iso: string) => new Date(iso + '+08:00');

test('UI8-6 「更多」的待考数按现在计算（与考试页「N 场待考」同口径），不读核心快照里的 status', () => {
  const list = [X({ id: 'a' }), X({ id: 'b', date: '2026-12-28', start: '2026-12-28T13:30', end: '2026-12-28T15:30' }), X({ id: 'c', date: null, start: null, end: null, status: 'unscheduled' })];
  assert.deepEqual(pendingExams(list, at('2026-11-03T07:50')).map(e => e.id), ['a', 'b']);
  assert.deepEqual(pendingExams(list, at('2026-11-03T09:00')).map(e => e.id), ['a', 'b'], '进行中仍算待考');
  assert.deepEqual(pendingExams(list, at('2026-11-03T10:00')).map(e => e.id), ['b'], '快照仍是 upcoming，结束后也不再计入');
});

test('macOS 应用内指南：macOS 只有菜单栏入口，不指向系统小组件库', () => {
  const g = widgetGuide('macos', ['tray', 'menu-bar', 'notifications', 'schedule-notifications', 'file-save', 'file-pick'])!;
  assert.match(g.title, /菜单栏/);
  assert.doesNotMatch(g.title + g.steps.join(''), /小组件|通知中心/);
  assert.match(g.steps.join(''), /下一节课/);
});
