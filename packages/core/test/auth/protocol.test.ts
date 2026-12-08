import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { classifyLoginHtml, readLoginPage, loginFormAction, friendlyCasError } from '../../src/auth/html.ts';

test('CAS recognizes wrong credentials, second factor and ordinary business HTML', () => {
  assert.equal(classifyLoginHtml('<span>用户名密码错误</span>'), 'wrong-password');
  assert.equal(classifyLoginHtml('<input name="WxCode">'), 'need-second-factor');
  assert.equal(classifyLoginHtml('<main>教务门户</main>'), 'success');
  const page = readLoginPage(`<form action='/tpass/login?service=x&amp;p=y' id='loginForm'>
    <input value='LT-合成' name='lt'><input name='rememberMe' value='false'>
    <span id='errormsg'>普通文案</span><span class="script_red" id="errormsghide">CA认证中心异常，请稍后再试</span>
  </form>`);
  assert.equal(page.fields.get('lt'), 'LT-合成');
  assert.deepEqual(page.remember, [['rememberMe', 'true']]);
  const base = 'https://cas.jlu.edu.cn/tpass/login';
  assert.equal(loginFormAction(page, base), base + '?service=x&p=y');
  assert.equal(loginFormAction(readLoginPage('<form id=loginForm action="login?service=x">'), base), base + '?service=x');
  assert.match(friendlyCasError(page.message, false), /CA认证中心异常.*校外 WebVPN/);
  assert.doesNotMatch(friendlyCasError(page.message, true), /校外 WebVPN/);
  assert.throws(() => loginFormAction(readLoginPage('<form id="loginForm" action="https://oa.jlu.edu.cn/">'), ''));
});

test('classifyLoginHtml accepts arbitrary HTML-shaped input', () => {
  const fragment = fc.oneof(fc.string(), fc.constantFrom('<form id="loginForm">', '<input name="WxCode">', '<span id="errormsg">', '&#x9999999;'));
  fc.assert(fc.property(fc.array(fragment, { maxLength: 40 }).map(parts => parts.join('')), html => {
    assert.ok(['need-second-factor', 'wrong-password', 'success'].includes(classifyLoginHtml(html)));
  }));
});
