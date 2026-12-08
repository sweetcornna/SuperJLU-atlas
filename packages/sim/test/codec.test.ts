import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strEnc, strDec } from '../src/des.ts';
import { vpnUrl, vpnDecode, encryptHost, decryptHost, oaAttachRes, oaAttachDecode } from '../src/codec.ts';
import { rng } from '../src/rng.ts';

test('DES strEnc 已知答案向量（tests/test_jwxt.py:11-28）', () => {
  assert.equal(strEnc('a', '1', '2', '3'), 'A62B4F77D5F8C6C7');
  assert.equal(strEnc('abcd', '1', '2', '3'), 'A9CF2704230383D1');
  assert.equal(strEnc('abcde', '1', '2', '3'), 'A9CF2704230383D100DE5835FF643FD8');
  assert.equal(strEnc('2021001234WrongPass!LT-TEST-abc', '1', '2', '3'),
    'B6FC8B80C5445D4B3F18F3B7CC8F793AADF1687CA51FC40AEE4D770A7CD23E1F06A44DF02FBE364323F565D94D86535E620B0E1BD16331DC39644174795FB4D0');
  assert.equal(strDec(strEnc('secret', 'neusoft', 'cas', 'pd'), 'neusoft', 'cas', 'pd'), 'secret');
  assert.equal(strEnc('upLT-1', '1', '2', '3'), strEnc('u' + 'p' + 'LT-1', '1', '2', '3'));
});

test('DES 性质：任意 BMP 非零码元串 strDec(strEnc(x)) == x（含中文、多块密钥）', () => {
  const r = rng(20261207);
  for (let i = 0; i < 300; i++) {
    const n = r.int(1, 40);
    let s = ''; for (let j = 0; j < n; j++) s += String.fromCharCode(r.chance(0.2) ? r.int(0x4e00, 0x9fff) : r.int(1, 0x7e));
    const k = [r.str(r.int(1, 9)), r.str(r.int(1, 5)), r.str(r.int(1, 5))] as const;
    const enc = strEnc(s, ...k);
    assert.equal(enc.length, Math.ceil(s.length / 4) * 16);
    assert.match(enc, /^[0-9A-F]+$/);
    assert.equal(strDec(enc, ...k), s);
  }
});

test('DES 模糊：strDec 对非法输入只抛 Error，不崩溃', () => {
  const r = rng(7);
  for (let i = 0; i < 300; i++) {
    const junk = r.str(r.int(0, 50), '0123456789ABCDEFxyz%');
    try { const v = strDec(junk, '1', '2', '3'); assert.equal(typeof v, 'string'); } catch (e) { assert.ok(e instanceof Error); }
  }
});

test('WebVPN URL 已知答案向量（tests/test_webvpn_route.py:15-21）', () => {
  assert.equal(vpnUrl('https://cas.jlu.edu.cn/tpass/login'),
    'https://vpn.jlu.edu.cn/https/48714f71342f7a336d582f7e285737375ccd605402c6dbebb4864756174f/tpass/login');
  for (const u of ['https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do', 'https://iedu.jlu.edu.cn:8443/jwapp/?x=1', 'http://iedu.jlu.edu.cn:8080/path']) {
    const v = new URL(vpnUrl(u));
    assert.equal(vpnDecode(v.pathname + v.search)!.url, u);
  }
  assert.equal(vpnUrl('https://vpn.jlu.edu.cn/x'), 'https://vpn.jlu.edu.cn/x');
});

test('WebVPN 性质：主机名往返 + 原始路径（含 * 与 %2A）逐字保留', () => {
  const r = rng(99);
  for (let i = 0; i < 200; i++) {
    const host = r.str(r.int(1, 12), 'abcdefghijklmnopqrstuvwxyz0123456789-') + '.' + r.pick(['jlu.edu.cn', 'example.org']);
    assert.equal(decryptHost(encryptHost(host)), host);
  }
  const d = vpnDecode('/https/' + encryptHost('iedu.jlu.edu.cn') + '/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do');
  assert.equal(d!.path, '/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do');
  assert.equal(vpnDecode('/https/zz/x'), null);
  assert.equal(vpnDecode('/login'), null);
});

test('OA 附件 res 与服务端 BASEEncoderAjax.jsp 输出一致（tests/test_notice_real_pages.py）并可反解', () => {
  const res = oaAttachRes('2026110309101223920408755.pdf', '附件1：吉林大学“2+3”辅导员专项考核工作实施办法.pdf', '71736581');
  const server = 'VFdwQmVVNXFSWGhOUkUxM1QxUkZkMDFVU1hsTmVtdDVUVVJSZDA5RVl6Rk9VelYzV2tkYVFUWmFi'
    + 'VVUxVEhVeVRXVXJPRzExVjFGcApaV0ZsYkN0WGEzQXJWM1J3ZFV0QmJrUkpjZ3BOSzB0QmJtVnBL'
    + 'MmhsVjNaMlQxZFNiVTlUTkdzcmJXaDFaV2xCWnl0aFozVlBWek53ClpWTTViazlYZFc1MVlWZDJa'
    + 'VmRMYm5WaGVteFROWGRhUjFwQlRucEZNMDE2V1RGUFJFVTlkMmhwY2c9PQ==';
  assert.equal(res, server);
  assert.deepEqual(oaAttachDecode(res), { saveName: '2026110309101223920408755.pdf', title: '附件1：吉林大学“2+3”辅导员专项考核工作实施办法.pdf', infoId: '71736581' });
  const r = rng(5);
  for (let i = 0; i < 100; i++) {
    const t = r.str(r.int(1, 80)) + '中文@名.pdf', id = String(r.int(1, 99999999));
    assert.deepEqual(oaAttachDecode(oaAttachRes('s' + i + '.pdf', t, id)), { saveName: 's' + i + '.pdf', title: t, infoId: id });
  }
});
