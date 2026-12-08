import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classNotifications } from '../../src/notify/index.ts';
import type { Session } from '../../src/api.ts';

// R8 Linux #1：休眠唤醒后不补发已经上完的课——上课提醒带下课时间 expiresAt（契约 v1.4），宿主过期即丢弃
test('上课提醒带 expiresAt = 下课时间（上海本地 ISO，与 at 同格式）', () => {
  const session = { slotId: 's1', date: '2026-12-14', start: '2026-12-14T08:00', end: '2026-12-14T09:40', week: 15,
    name: '高等数学', place: '一教 101', teacher: '' } as Session;
  const [n] = classNotifications([session], 10, new Date('2026-12-13T00:00:00+08:00'));
  assert.equal(n!.at, '2026-12-14T07:50:00');
  assert.equal(n!.expiresAt, '2026-12-14T09:40:00');
  assert.equal(n!.body, '08:00 · 一教 101', '正文写开课时刻，迟到投递也不误导');
  assert.deepEqual(classNotifications([session], 10, new Date('2026-12-14T07:50:00+08:00')), [n], 'S16：到点时保留原 ID');
  assert.deepEqual(classNotifications([session], 10, new Date('2026-12-14T09:40:00+08:00')), [], 'S16：下课即过期');
});
test('没有下课时间时不带 expiresAt', () => {
  const session = { slotId: 's1', date: '2026-12-14', start: '2026-12-14T08:00', end: '', week: 15, name: '高等数学', place: '', teacher: '' } as Session;
  const [n] = classNotifications([session], 10, new Date('2026-12-13T00:00:00+08:00'));
  assert.equal('expiresAt' in n!, false);
  assert.deepEqual(classNotifications([session], 10, new Date('2026-12-14T07:50:00+08:00')), [], 'S16：只有开课时间的提醒到点后不再发布');
});
