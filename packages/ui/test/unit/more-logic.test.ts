// 更多页纯逻辑（node --test）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountLine, legacyNote, b64ToUtf8, fileName, networkVerdict, reminderCoverage, reminderLabel, utf8ToB64, widgetGuide, previewBackup, overlayCount } from '../../src/pages/more/logic.ts';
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
  assert.match(accountLine(s({ account: null, legacyLoginNeedsConfirmation: true })), /已导入旧版资料，请重新登录/);
  assert.equal(accountLine(s({ legacyLoginNeedsConfirmation: true })), 'zs · 教务会话有效', '已有账号时不再提示');
  assert.match(reminderCoverage(15, '2026-11-09') ?? '', /^已安排到 11月9日/);
  assert.equal(reminderCoverage(0, '2026-11-09'), undefined, '提醒关闭时不显示');
  assert.equal(reminderCoverage(15, null), undefined);
  assert.equal(reminderCoverage(15, undefined), undefined, '旧宿主不报告覆盖范围');
  assert.equal(accountLine(s({})), 'zs · 教务会话有效');
  assert.match(accountLine(s({ session: { jwxt: 'expired', vpn: 'none', checkedAt: null } })), /登录已过期/);
});

test('小组件说明：移动端有小组件、macOS 走菜单栏、Windows/Linux 走托盘、其余没有', () => {
  assert.match(widgetGuide('ios', [])!.steps.join(), /添加小组件/);
  assert.match(widgetGuide('android', [])!.title, /Android/);
  assert.match(widgetGuide('macos', ['menu-bar'])!.steps.join(), /菜单栏/);
  assert.match(widgetGuide('windows', ['tray'])!.title, /托盘/);
  assert.equal(widgetGuide('windows', []), null);
  assert.equal(widgetGuide('web-dev', ['file-save']), null);
});

test('课表修改备份预览：v1 / Atlas 两种形状、按学期统计、已有修改的替换提示、无效内容', () => {
  const mine = JSON.stringify({ version: 2, terms: { '2026-2027-1': [{ op: 'add' }, { op: 'hide' }], '2025-2026-2': [{ op: 'add' }] } });
  const v1 = JSON.stringify({ version: 2, terms: { '2026-2027-1': [{ op: 'add' }, { op: 'edit' }, { op: 'hide' }], '2025-2026-1': { ops: [{ op: 'add' }] }, '2024-2025-1': [] } });
  const p = previewBackup(v1, mine, '2026-2027-1');
  assert.ok(!('error' in p));
  assert.deepEqual([p.total, p.adds, p.edits, p.hides, p.other], [4, 2, 1, 1, 0]);
  assert.deepEqual(p.terms, [{ term: '2026-2027-1', count: 3, existing: 2, current: true }, { term: '2025-2026-1', count: 1, existing: 0, current: false }], '空学期不列出');
  const legacy = previewBackup(JSON.stringify({ ops: [{ op: 'add' }, { op: 'x' }] }), mine, '2026-2027-1');
  assert.ok(!('error' in legacy));
  assert.deepEqual([legacy.total, legacy.other, legacy.terms[0]!.existing, legacy.terms[0]!.current], [2, 1, 2, true], '只有 ops 的旧格式归当前学期');
  assert.match((previewBackup('{', mine, null) as { error: string }).error, /不是有效的 JSON/);
  assert.match((previewBackup('[]', mine, null) as { error: string }).error, /不是 SuperJLU/);
  assert.match((previewBackup('{"version":3,"ops":[]}', mine, null) as { error: string }).error, /不是 SuperJLU/);
  assert.match((previewBackup('{"format":"x","ops":[{"op":"add"}]}', mine, null) as { error: string }).error, /不是 SuperJLU/, '与核心一致：未知顶层字段拒绝');
  assert.match((previewBackup('{"terms":{}}', mine, null) as { error: string }).error, /没有课表修改/);
  assert.equal(overlayCount(mine), 3);
  assert.equal(overlayCount('{}'), 0);
  assert.equal(overlayCount('garbage'), 0);
});

// C8-1 界面：旧版个人课表无法确认属于当前账号时（核心在已登录时仍置 legacyLoginNeedsConfirmation），告诉用户怎么取回
test('legacyNote：未登录提示重新登录；已登录但旧课表未并入时说明导出再导入；演示/无标记不提示', () => {
  const s = (o: object) => ({ account: { username: 'zs' }, demo: false, legacyLoginNeedsConfirmation: undefined, ...o }) as Parameters<typeof legacyNote>[0];
  assert.match(legacyNote(s({ account: null, legacyLoginNeedsConfirmation: true }))!, /重新完成一次/);
  assert.match(legacyNote(s({ legacyLoginNeedsConfirmation: true }))!, /没有自动并入.*退出登录后「导出课表修改」.*「导入课表修改」/);
  assert.equal(legacyNote(s({})), undefined);
  assert.equal(legacyNote(s({ demo: true, legacyLoginNeedsConfirmation: true })), undefined);
});
