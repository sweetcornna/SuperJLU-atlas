import assert from 'node:assert/strict';
import test from 'node:test';
import { aes128Cfb } from '../../src/crypto/aes.ts';

test('NIST SP 800-38A F.3.13/14 AES-128-CFB128 across full and partial blocks', () => {
  const buffer = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
  const key = buffer('2b7e151628aed2a6abf7158809cf4f3c');
  const iv = buffer('000102030405060708090a0b0c0d0e0f');
  const plain = buffer('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710');
  const cipher = buffer('3b3fd92eb72dad20333449f8e83cfb4ac8a64537a0b3a93fcde3cdad9f1ce58b26751f67a3cbb140b1808cf187a4f4dfc04b05357c5d1c0eeac4c66f9ff7f2e6');
  for (const length of [0, 1, 31, 64]) {
    assert.deepEqual(aes128Cfb(plain.subarray(0, length), key, iv), cipher.subarray(0, length));
    assert.deepEqual(aes128Cfb(cipher.subarray(0, length), key, iv, true), plain.subarray(0, length));
  }
});
