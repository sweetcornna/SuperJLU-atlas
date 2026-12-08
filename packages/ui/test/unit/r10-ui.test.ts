// R10 前端审查 UI10-3 的纯逻辑复现与回归：导入结果的 issues 有的是「提示」（修改已生效，如「教务更新了这门课，请核对个人修改」），
// 标题按 written（缺省时 applied）说已导入几项、有几条提示，不断言「暂未生效」或「没有导入」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importSummary } from '../../src/pages/more/logic.ts';

const cur = '2026-2027-1';
const hint = '原课名|2|1-2：教务更新了这门课，请核对个人修改';

test('UI10-3 修改已生效但带提示：标题是「已导入 N 项，有 M 条提示」', () => {
  const s = importSummary({ applied: 1, issues: [hint], written: [{ term: cur, count: 1 }] }, cur);
  assert.deepEqual([s.total, s.title, s.text], [1, '已导入 1 项，有 1 条提示', '已导入 1 项课表修改']);
  // 旧核心（没有 written）同样只说提示条数：applied 里本来就含已生效但带提示的项
  assert.equal(importSummary({ applied: 1, issues: [hint] }, cur).title, '已导入 1 项，有 1 条提示');
  // 其他学期的写入照常说明
  assert.equal(importSummary({ applied: 1, issues: [hint, 'x'], written: [{ term: cur, count: 2 }, { term: '2025-2026-2', count: 1 }] }, cur).title,
    '已导入 3 项（其中 1 项属于其他学期），有 2 条提示');
});
