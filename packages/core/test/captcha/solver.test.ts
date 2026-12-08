import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import fc from 'fast-check';
import * as solver from '../../src/captcha/solver.ts';

import { captchaDimensions, solveImage } from '../../src/captcha/image.ts';
import { TEMPLATE_DATA } from '../../src/captcha/template-data.ts';
import { fixtureRoot, labels, recordedImage } from './fixture.ts';

test('all 8 original captcha JPEGs match v1 using HostBridge grayscale', async () => {
  for (const [name, expected] of Object.entries(labels)) {
    const bytes = readFileSync(new URL(name, fixtureRoot));
    assert.equal(await solveImage(recordedImage, bytes), expected, name);
  }
});

test('the packed digit templates match the canonical v1 library', () => {
  const url = new URL('../../../../jlu_toolkit/data/digit_templates.json', import.meta.url);
  const { tw, th, items } = JSON.parse(readFileSync(url, 'utf8'));
  assert.deepEqual([tw, th], [12, 16]);
  assert.deepEqual(Buffer.from(TEMPLATE_DATA, 'base64'), Buffer.concat(
    items.map(([digit, hex]) => Buffer.concat([Buffer.from([Number(digit)]), Buffer.from(hex, 'hex')])),
  ));
});

test('image validation accepts bounded dimensions or rejects arbitrary data', () => {
  fc.assert(fc.property(fc.uint8Array({ maxLength: 1024 }), bytes => {
    const dims = captchaDimensions(bytes);
    if (dims) assert.ok(dims.every(n => n >= 10 && n <= 2000));
  }));
  assert.equal(captchaDimensions(readFileSync(new URL('0000.jpg', fixtureRoot)).subarray(0, 100)), undefined);
});

test('REV1-10 packed nearest-neighbor feature bytes match v1 Pillow at crop widths 8, 16 and 32', () => {
  // Golden bytes from v1 captcha_solver._crop_norm (Pillow NEAREST), packed low bit first.
  const golden = [
    [8, '991122469e1b2762c4981d3a5e9c192162e4d87d22468cd9'],
    [16, 'd35154287a550587aaf25055aa3a1d4585a2ba5870a82a0f'],
    [32, '10c9ffcf04b3fdb7080048f7030091fcff4c02d07f8b0080'],
  ] as const;
  for (const [width, expected] of golden) {
    const height = 19;
    const mask = Uint8Array.from({ length: width * height }, (_, i) =>
      Number(((i % width) * 7 + Math.floor(i / width) * 3) % 11 < 5));
    const result = solver.digitFeatures(mask, width, height, { x0: 0, x1: width - 1, y0: 0, y1: height - 1 });
    assert.equal(Buffer.from(result).toString('hex'), expected, 'crop width ' + width);
  }
});
