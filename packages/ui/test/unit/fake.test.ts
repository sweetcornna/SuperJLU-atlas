// FakeApp（api.ts 的内存实现）：登录各分支、调课/停课/假期、个人修改与撤销（性质测试）、小组件快照。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSuperJLU } from '../../src/fake/index.ts';
import type { HostBridge, OverlayOp, WidgetSnapshot } from '../../src/types.ts';
import { rng } from './prng.ts';

const NOW = new Date('2026-10-27T10:20:00+08:00');
function stubHost() {
  const kv = new Map<string, unknown>(), published: WidgetSnapshot[] = [];
  const host = {
    info: async () => ({ platform: 'web-dev', osVersion: '', appVersion: '', build: '', locale: 'zh-CN', colorScheme: 'light', reduceMotion: false, safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, capabilities: [], debug: false }),
    http: { request: async () => { throw new Error('不允许联网'); } },
    store: { get: async (k: string) => kv.get(k) ?? null, set: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); }, list: async () => [...kv.keys()] },
    prefs: { get: async () => null, set: async () => {} },
    image: { decodeGray: async () => ({ width: 0, height: 0, pixels: '' }) },
    open: { url: async () => {} }, file: { save: async () => 'saved' as const },
    clipboard: { write: async () => {}, clear: async () => {} },
    notify: { permission: async () => 'denied' as const, schedule: async () => {}, show: async () => {} },
    widget: { publish: async (s: WidgetSnapshot) => { published.push(s); } },
    ui: { setChrome: async () => {}, ready: async () => {} },
    on: () => () => {},
  } as unknown as HostBridge;
  return { host, published };
}
async function app(seed: 'student' | 'empty' | 'noterm' = 'student') {
  const h = stubHost();
  const a = createSuperJLU(h.host, { now: () => NOW, seed, latency: 0 });
  await a.init();
  return { a, ...h };
}

test('登录：密码错误、离线、需要 VPN 各自给出可读错误', async () => {
  const { a } = await app('empty');
  const r1 = await a.auth.start('zhangsan', 'wrong', false);
  assert.equal(r1.step, 'error');
  assert.equal(r1.step === 'error' && r1.error.code, 'wrong-password');
  const r2 = await a.auth.start('offline', 'x', false);
  assert.equal(r2.step === 'error' && r2.error.code, 'offline');
  const r3 = await a.auth.start('vpn', 'x', false);
  assert.equal(r3.step === 'error' && r3.error.code, 'need-vpn');
  assert.equal(a.state.get().account, null);
});

test('登录：图形验证码识别失败重试一次 → 发码 → 错码 → 正确码成功；与真实核心一致，同步由界面显式调用', async () => {
  const { a } = await app('empty');
  assert.equal((await a.auth.start('captcha-user', 'pw', true)).step, 'need-second-factor');
  const s1 = await a.auth.sendCode();
  assert.deepEqual([s1.step, s1.step === 'need-second-factor' && s1.retry], ['need-second-factor', true]);
  assert.equal((await a.auth.sendCode()).step, 'code-sent');
  const bad = await a.auth.verify('000000');
  assert.equal(bad.step, 'code-sent');
  assert.match(bad.step === 'code-sent' ? bad.error ?? '' : '', /验证码不正确/);
  assert.equal((await a.auth.verify('12345')).step, 'code-sent', '非 6 位数字也拒绝');
  const ok = await a.auth.verify('246810');
  assert.deepEqual(ok, { step: 'success', username: 'captcha-user' });
  assert.equal(a.state.get().account?.username, 'captcha-user');
  assert.equal(a.state.get().slots.length, 0, '核心不会在登录成功后自动同步');
  await a.sync.all();
  assert.ok(a.state.get().slots.length > 0, '界面调用 sync.all 后出现课表');
});

test('第 8 周：计算机网络周五调到周六、体育周三停课；关闭自动应用后按原始安排', async () => {
  const { a } = await app();
  assert.equal(a.schedule.currentWeek(), 8);
  const w = a.schedule.week(8);
  const net = w.filter(s => s.name === '计算机网络');
  assert.ok(net.some(s => s.adjusted?.kind === 'moved' && s.date === '2026-10-31'), '周六出现调入的课');
  assert.ok(net.some(s => s.adjusted?.kind === 'cancelled' && s.date === '2026-10-30'), '周五原课标记已调走');
  assert.ok(w.some(s => s.name.startsWith('体育') && s.adjusted?.kind === 'cancelled'));
  await a.settings.set('applyAdjustments', false);
  assert.ok(a.schedule.week(8).every(s => !s.adjusted));
});

test('国庆周：假期当天的课全部标记停课', async () => {
  const { a } = await app();
  const w4 = a.schedule.week(4); // 2026-09-28 ~ 10-04
  const holiday = w4.filter(s => s.date === '2026-10-01' || s.date === '2026-10-02'); // 10-03/04 是周末，周末的社团课照常
  assert.ok(holiday.length > 0);
  assert.ok(holiday.every(s => s.adjusted?.kind === 'cancelled'));
  assert.ok(w4.some(s => s.date === '2026-10-03' && !s.adjusted), '假期表里没有的周六照常');
});

test('个人修改：随机 add/edit/hide 序列全部撤销后回到初始课表（性质测试）', async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const r = rng(seed), { a } = await app();
    const initial = JSON.stringify(a.state.get().slots);
    let n = 0;
    for (let i = 0; i < 8; i++) {
      const slots = a.state.get().slots, pick = slots[Math.floor(r() * slots.length)]!;
      const k = r();
      const op: OverlayOp = k < 0.4
        ? { op: 'add', slot: { name: '自习' + i, place: '', teacher: '', weekday: (1 + Math.floor(r() * 7)) as 1, periods: [1 + Math.floor(r() * 5), 6], weeks: [1 + Math.floor(r() * 16)] } }
        : k < 0.7 ? { op: 'edit', id: pick.id, patch: { place: '改到' + i } }
        : { op: 'hide', id: pick.id, ...(r() < 0.5 ? { weeks: [8] } : {}) };
      await a.schedule.overlay(op);
      n++;
    }
    for (let i = 0; i < n; i++) await a.schedule.overlay({ op: 'undo' });
    assert.equal(JSON.stringify(a.state.get().slots), initial, 'seed ' + seed);
  }
});

test('隐藏某一周：只有那一周不显示，其他周照常', async () => {
  const { a } = await app();
  const ds = a.state.get().slots.find(s => s.name === '数据结构')!;
  await a.schedule.overlay({ op: 'hide', id: ds.id, weeks: [8] });
  assert.ok(!a.schedule.week(8).some(s => s.slotId === ds.id));
  assert.ok(a.schedule.week(9).some(s => s.slotId === ds.id));
});

test('课程颜色是调色板键 c0–c11，且前 12 门课互不相同', async () => {
  const { a } = await app();
  const school = a.state.get().slots.filter(s => s.source === 'school');
  const firstColors = [...new Set(school.map(s => s.name))].slice(0, 12).map(n => school.find(s => s.name === n)!.color);
  assert.ok(firstColors.every(c => /^c(1[01]|\d)$/.test(c)));
  assert.equal(new Set(firstColors).size, firstColors.length);
});

test('小组件快照：v2、上海时区、按开始时间排序、带主题与文案', async () => {
  const { a, published } = await app();
  await a.widgets.publish();
  const s = published.at(-1)!;
  assert.equal(s.v, 2);
  assert.equal(s.timezone, 'Asia/Shanghai');
  assert.ok(s.sessions.length > 0);
  for (let i = 1; i < s.sessions.length; i++) assert.ok(s.sessions[i - 1]!.start <= s.sessions[i]!.start);
  assert.ok(s.theme.light.bg && s.theme.dark.bg);
  assert.ok(Object.keys(s.strings).length > 0);
});

test('空数据与缺开学日期的种子', async () => {
  const e = await app('empty');
  assert.equal(e.a.state.get().slots.length, 0);
  assert.equal(e.a.state.get().account, null);
  const n = await app('noterm');
  assert.equal(n.a.state.get().calendar?.termStart, null);
  assert.equal(n.a.schedule.currentWeek(), null);
  await n.a.schedule.setTermStart('2026-09-07');
  assert.equal(n.a.schedule.currentWeek(), 8);
});

test('契约 v1.3 storageReset：FakeApp 与核心一致——收到宿主事件清空档案并置 AppState.storageReset（经宿主持久化），dismissStorageReset 清掉', async () => {
  const h = stubHost();
  const listeners: ((e: unknown) => void)[] = [];
  const prefs = new Map<string, unknown>();
  Object.assign(h.host, {
    on: (l: (e: unknown) => void) => { listeners.push(l); return () => {}; },
    prefs: { get: async (k: string) => prefs.get(k) ?? null, set: async (k: string, v: unknown) => { prefs.set(k, v); } },
  });
  const a = createSuperJLU(h.host, { now: () => NOW, seed: 'student', latency: 0 });
  await a.init();
  assert.ok(a.state.get().account && a.state.get().grades.length);
  for (const l of listeners) l({ type: 'storageReset', reason: 'key-missing' });
  const s = a.state.get();
  assert.equal(s.storageReset?.reason, 'key-missing');
  assert.equal(s.account, null);
  assert.deepEqual([s.grades.length, s.slots.length, s.savedAccounts.length], [0, 0, 0]);
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(prefs.get('fake_storage_reset'), s.storageReset);
  // 没确认就重启：提示还在
  const b = createSuperJLU(h.host, { now: () => NOW, seed: 'empty', latency: 0 });
  await b.init();
  assert.deepEqual(b.state.get().storageReset, s.storageReset);
  await b.notices.dismissStorageReset!();
  assert.equal(b.state.get().storageReset, undefined);
  assert.equal(prefs.get('fake_storage_reset'), null);
});
