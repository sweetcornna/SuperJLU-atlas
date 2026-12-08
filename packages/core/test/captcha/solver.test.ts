import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import fc from 'fast-check';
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
