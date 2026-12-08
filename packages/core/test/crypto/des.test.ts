import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { strDec, strEnc } from '../../src/crypto/des.ts';

test('core-B11 uses browser UTF-16 units for supplementary characters', () => {
  // Python uses 4 code points and returns 93BA27973110D9E0.
  assert.equal(strEnc('a😀bc'), 'E41D6813244C3976DF423CAA640D9D70');
  // Python truncates U+20BB7 to U+0BB7 and returns A2AB2B710EEEC5EF.
  assert.equal(strEnc('学😀𠮷'), '342F14064D4449EAEDE7EEB5696B34D5');
});

test('TPASS known answers from tests/test_jwxt.py', () => {
  assert.equal(strEnc('a'), 'A62B4F77D5F8C6C7');
  assert.equal(strEnc('abcd'), 'A9CF2704230383D1');
  assert.equal(strEnc('abcde'), 'A9CF2704230383D100DE5835FF643FD8');
  assert.equal(strEnc('2021001234WrongPass!LT-TEST-abc'),
    'B6FC8B80C5445D4B3F18F3B7CC8F793AADF1687CA51FC40AEE4D770A7CD23E1F06A44DF02FBE364323F565D94D86535E620B0E1BD16331DC39644174795FB4D0');
  assert.equal(strDec(strEnc('secret', 'neusoft', 'cas', 'pd'), 'neusoft', 'cas', 'pd'), 'secret');
});

test('DES round-trips nonzero UTF-16 units, including isolated surrogates', () => {
  const units = fc.array(fc.integer({ min: 1, max: 65535 }), { maxLength: 32 })
    .map(values => String.fromCharCode(...values));
  fc.assert(fc.property(units, units, (message, key) => {
    assert.equal(strDec(strEnc(message, key, '2', '3'), key, '2', '3'), message);
  }));
});
