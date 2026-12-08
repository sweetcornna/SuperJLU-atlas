// 登录流程纯逻辑与错误归一（node --test）。性质测试用 mulberry32 种子复现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginView, normalizeCaptcha, normalizeCode, normalizeUsername, looksLikeStudentId, resendLeft } from '../../src/pages/login/logic.ts';
import { classify, isTechnical, TITLES } from '../../src/pages/login/errors.ts';
import { splitRules } from '../../src/pages/login/css.ts';
import type { LoginStep } from '../../src/types.ts';
import { rng } from './prng.ts';

test('loginView：每个 LoginStep 都有确定的阶段、主按钮与忙碌状态', () => {
  const v = (s: LoginStep, prev?: 'form' | 'code') => loginView(s, prev);
  assert.deepEqual([v({ step: 'idle' }).phase, v({ step: 'idle' }).primary.act, v({ step: 'idle' }).busy], ['form', 'start', false]);
  assert.equal(v({ step: 'submitting' }).busy, true);
  assert.match(v({ step: 'submitting' }).progress!, /验证账号密码/);
  const nsf = v({ step: 'need-second-factor' });
  assert.deepEqual([nsf.phase, nsf.autoSend, nsf.busy, nsf.passed], ['code', true, true, true], '第一次进入二次认证：自动发码');
  const retry = v({ step: 'need-second-factor', retry: true, error: '暂时没能自动通过校验' });
  assert.deepEqual([retry.autoSend, retry.busy, retry.primary.act, retry.primary.label], [false, false, 'send', '重新发送'], 'retry 绝不自动重发（防限流）');
  assert.equal(retry.error?.text, '暂时没能自动通过校验');
  assert.match(v({ step: 'sending-code' }).progress!, /图形验证码/);
  assert.deepEqual([v({ step: 'code-sent' }).primary.act, v({ step: 'code-sent' }).error], ['verify', null]);
  assert.equal(v({ step: 'code-sent', error: '验证码错误' }).error?.text, '验证码错误');
  assert.equal(v({ step: 'verifying' }).busy, true);
  assert.equal(v({ step: 'success', username: 'a' }).done, true);
});

test('loginView：错误分流到正确的出口（WebVPN / 检测网络 / 锁定 / 稍后 / 重新开始）', () => {
  const e = (code: string, message: string, prev: 'form' | 'code' = 'form') => loginView({ step: 'error', error: { code, message } } as LoginStep, prev);
  assert.equal(e('need-vpn', '校外网络无法直连教务').error?.hint, 'vpn');
  assert.equal(e('offline', '连不上').error?.hint, 'network');
  assert.equal(e('wrong-password', '您的账号已被锁定，请 30 分钟后再试').error?.hint, 'locked');
  assert.equal(e('wrong-password', '用户名或密码错误').error?.hint, null);
  assert.equal(e('school-down', '统一身份认证服务暂时不可用').error?.hint, 'later');
  assert.equal(e('session-expired', '登录流程已失效', 'code').phase, 'form', '流程失效回到表单');
  assert.equal(e('session-expired', '登录流程已失效').error?.hint, 'restart');
  const rl = e('rate-limited', '发送太频繁', 'code');
  assert.deepEqual([rl.phase, rl.primary.act, rl.error?.hint], ['code', 'send', 'later'], '发码限流：停在验证码阶段');
  assert.equal(e('need-second-factor', '请输入微信验证码', 'code').phase, 'code');
  assert.equal(e('wrong-password', 'x', 'code').phase, 'form');
});

test('normalizeCaptcha：手填图形码只留 4 位半角数字', () => {
  assert.equal(normalizeCaptcha('１２ 3a4'), '1234');
  assert.equal(normalizeCaptcha('123456'), '1234');
  assert.equal(normalizeCaptcha('ab'), '');
});

test('normalizeCode：全角数字、空格、字母、超长', () => {
  assert.equal(normalizeCode('１２３ 456'), '123456');
  assert.equal(normalizeCode('12a3-45b6789'), '123456');
  assert.equal(normalizeCode(''), '');
  const r = rng(11);
  for (let i = 0; i < 5000; i++) {
    const s = Array.from({ length: Math.floor(r() * 20) }, () => String.fromCharCode(Math.floor(r() * 0xffff))).join('');
    const c = normalizeCode(s);
    assert.ok(/^\d{0,6}$/.test(c), JSON.stringify(s));
    assert.equal(normalizeCode(c), c, '幂等');
  }
});

test('账号：去掉邮箱后缀；纯数字 ≥ 8 位提示可能是学号', () => {
  assert.equal(normalizeUsername('  zhangsan2124@mails.jlu.edu.cn '), 'zhangsan2124');
  assert.equal(looksLikeStudentId('21240101'), true);
  assert.equal(looksLikeStudentId('zhangsan2124'), false);
});

test('resendLeft：60 秒倒计时、未发送为 0、不出负数', () => {
  assert.equal(resendLeft(null, 1000), 0);
  assert.equal(resendLeft(0, 0), 60);
  assert.equal(resendLeft(0, 1), 60);
  assert.equal(resendLeft(0, 59_001), 1);
  assert.equal(resendLeft(0, 60_000), 0);
  assert.equal(resendLeft(0, 999_999), 0);
  assert.equal(resendLeft(10_000, 0), 60, '时钟回拨不超过 60');
});

test('classify：UserError / NetworkError / SessionExpired / ParseError / HostError 各自归类', () => {
  assert.equal(classify({ code: 'wrong-password', message: '用户名或密码错误' }).kind, 'wrong-password');
  assert.equal(classify(Object.assign(new Error('超时'), { kind: 'timeout' })).kind, 'offline');
  assert.equal(classify(Object.assign(new Error('x'), { kind: 'need-vpn' })).kind, 'need-vpn');
  assert.equal(classify(Object.assign(new Error('x'), { kind: 'http', status: 429 })).kind, 'rate-limited');
  assert.equal(classify(Object.assign(new Error('x'), { kind: 'http', status: 403 })).kind, 'denied');
  assert.equal(classify(Object.assign(new Error('x'), { kind: 'http', status: 502 })).kind, 'school-down');
  assert.equal(classify(Object.assign(new Error('登录已过期'), { site: 'oa' })).kind, 'session-expired');
  assert.equal(classify(Object.assign(new Error('教室记录未获取完整，无法确认查询结果'), { where: 'rooms.query' })).kind, 'incomplete');
  assert.equal(classify(Object.assign(new Error('教室记录分页重复，无法确认查询结果'), { where: 'rooms.query' })).kind, 'incomplete');
  assert.equal(classify(Object.assign(new Error('请选择有效日期'), { where: 'rooms.query' })).kind, 'parse', '校验错误不是"数据不完整"');
  assert.equal(classify({ code: 'parse', message: '教室记录未获取完整，无法确认查询结果' }).kind, 'incomplete');
  assert.equal(classify({ code: 'network', message: 'x' }).kind, 'offline', 'HostError network');
  assert.equal(classify({ code: 'cancelled', message: '' }).kind, 'cancelled');
  assert.equal(classify(new Error('请退出演示模式后使用这项服务')).kind, 'demo');
  assert.equal(classify(new Error('本版本尚未装配此模块')).text, '这个版本还不支持这项功能。');
});

test('classify（ui-B15 UI 侧）：技术性文案不给用户看，换成该类的说明', () => {
  const f = classify(Object.assign(new Error('空教室接口 kxjscx/cxkxjs.do 返回 HTTP 502：Traceback (most recent call last)'), { kind: 'http', status: 502 }));
  assert.equal(f.kind, 'school-down');
  assert.doesNotMatch(f.text, /HTTP|cxkxjs|Traceback/);
  assert.equal(classify(new Error('Expecting value: line 1 column 1 (char 0)')).text, '请稍后再试；如果一直失败，请重新打开 SuperJLU。');
  assert.equal(isTechnical('x'.repeat(161)), true);
  assert.equal(isTechnical('连不上学校 OA'), false);
});

test('classify 性质：任意输入不抛错，kind 已知，文案非空且 ≤ 160 字', () => {
  const r = rng(20261208);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]!;
  const vals = [undefined, null, 0, 1, '', 'x', true, [], {}, NaN, 'HTTP 500', '演示模式', '无法确认查询结果', 'a'.repeat(400)];
  const keys = ['code', 'kind', 'site', 'where', 'status', 'message', 'detail'];
  for (let i = 0; i < 20000; i++) {
    let v: unknown;
    const roll = r();
    if (roll < 0.15) v = pick(vals);
    else if (roll < 0.2) v = new Proxy({}, { get() { throw new Error('boom'); } });
    else { const o: Record<string, unknown> = {}; for (let k = Math.floor(r() * 4); k > 0; k--) o[pick(keys)] = r() < 0.5 ? pick(vals) : pick(['offline', 'http', 'need-vpn', 'parse', 'denied', 'timeout', 'zzz', 'session-expired']); v = r() < 0.3 ? Object.assign(new Error(String(pick(vals))), o) : o; }
    const f = classify(v);
    assert.ok(f.kind in TITLES, f.kind);
    assert.ok(f.text.length > 0 && f.text.length <= 160, f.text);
    assert.equal(f.title, TITLES[f.kind]);
  }
});

test('splitRules：按顶层花括号切分，@media 整块保留，去注释', () => {
  assert.deepEqual(splitRules('.a{x:1}/* {注释} */\n@media (min-width:1px){.b{y:2}.c{z:3}}  .d{w:4}'), ['.a{x:1}', '@media (min-width:1px){.b{y:2}.c{z:3}}', '.d{w:4}']);
  assert.deepEqual(splitRules(''), []);
  assert.deepEqual(splitRules('}}.a{b:c}'), ['}}.a{b:c}'], '多余的右括号不会让深度变负');
});
