import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import gray from './gray.json' with { type: 'json' };

export const fixtureRoot = new URL('../../../../tests/fixtures/captcha_solve/', import.meta.url);
export const labels: Record<string, string> = JSON.parse(readFileSync(new URL('labels.json', fixtureRoot), 'utf8'));

// The recorded result of Pillow Image.open(...).convert('L'), using the source JPEG's digest as the key.
const grades = new Map(Object.values(gray).map(({ sha256, deflated, width, height }) => [sha256, {
  width, height, pixels: inflateSync(Buffer.from(deflated, 'base64')).toString('base64'),
}]));

export const recordedImage = {
  async decodeGray(base64: string) {
    const hash = createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');
    const fixture = grades.get(hash);
    if (!fixture) throw new Error('No grayscale fixture for this image');
    return fixture;
  },
};
