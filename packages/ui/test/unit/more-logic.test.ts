// 更多页纯逻辑（node --test）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountLine, b64ToUtf8, fileName, networkVerdict, reminderLabel, utf8ToB64, widgetGuide } from '../../src/pages/more/logic.ts';
import { rng } from './prng.ts';

test('UTF-8 ↔ base64 往返：中文、emoji、超长文本（分块不爆栈）', () => {
  for (const s of ['', 'abc', '课表修改 · 第8周', '😀𠀀', 'x'.repeat(300_000) + '吉']) assert.equal(b64ToUtf8(utf8ToB64(s)), s);
  assert.equal(utf8ToB64('吉'), Buffer.from('吉').toString('base64'));
  const r = rng(5);
  for (let i = 0; i < 2000; i++) {
    const s = Array.from({ length: Math.floor(r() * 40) }, () => String.fromCodePoint(Math.floor(r() * 0xd7ff))).join('');
    assert.equal(b64ToUtf8(utf8ToB64(s)), s);
  }
});

test('导出文件名与提醒文案', () => {
  assert.equal(fileName('课表修改', '2026-10-27', 'json'), 'SuperJLU-课表修改-20261027.json');
  assert.equal(reminderLabel(null), '关');
  assert.equal(reminderLabel(10), '提前 10 分钟');
});

const items = (cas: boolean, jw: boolean, oa: boolean, vpn: boolean) => [
  { name: '统一认证', ok: cas, ms: 40, detail: '' }, { name: '教务系统', ok: jw, ms: 50, detail: '' },
  { name: '学校 OA（直连检测）', ok: oa, ms: 60, detail: '' }, { name: 'WebVPN 门户', ok: vpn, ms: 90, detail: '' },
];
test('检测连接结论：校外建议 WebVPN、校内建议直连、全挂提示检查网络', () => {
  assert.equal(networkVerdict([], 'direct'), null);
  assert.deepEqual(networkVerdict(items(true, false, false, true), 'direct')?.suggest, 'webvpn');
  assert.equal(networkVerdict(items(true, false, false, true), 'webvpn')?.suggest, null, '已经是 WebVPN 不再建议');
  assert.equal(networkVerdict(items(true, true, true, true), 'webvpn')?.suggest, 'direct');
  assert.equal(networkVerdict(items(true, true, true, true), 'direct')?.tone, 'ok');
  assert.equal(networkVerdict(items(false, false, false, false), 'direct')?.tone, 'bad');
  assert.equal(networkVerdict(items(false, true, true, true), 'direct')?.tone, 'warn');
  // 名称变化时按核心的固定顺序回退
  const renamed = items(true, false, false, true).map((x, i) => ({ ...x, name: 'site' + i }));
  assert.equal(networkVerdict(renamed, 'direct')?.suggest, 'webvpn');
});

test('账号卡副标题：演示 / 未登录 / 各会话状态', () => {
  const s = (o: object) => ({ demo: false, account: { username: 'zs' }, session: { jwxt: 'ok' as const, vpn: 'none' as const, checkedAt: null }, ...o });
  assert.match(accountLine(s({ demo: true })), /演示模式/);
  assert.match(accountLine(s({ account: null })), /登录后同步/);
  assert.equal(accountLine(s({})), 'zs · 教务会话有效');
  assert.match(accountLine(s({ session: { jwxt: 'expired', vpn: 'none', checkedAt: null } })), /登录已过期/);
});

test('小组件说明：移动端与 macOS 有小组件、Windows/Linux 走托盘、其余没有', () => {
  assert.match(widgetGuide('ios', [])!.steps.join(), /添加小组件/);
  assert.match(widgetGuide('android', [])!.title, /Android/);
  assert.match(widgetGuide('macos', ['menu-bar'])!.steps.join(), /菜单栏/);
  assert.match(widgetGuide('windows', ['tray'])!.title, /托盘/);
  assert.equal(widgetGuide('windows', []), null);
  assert.equal(widgetGuide('web-dev', ['file-save']), null);
});
