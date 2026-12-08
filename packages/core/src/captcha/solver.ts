import { decodeBase64 } from '../net/response.ts';
import { TEMPLATE_DATA } from './template-data.ts';

interface Box { x0: number; x1: number; y0: number; y1: number; }

const tw = 12;
const th = 16;
const popcount = Uint8Array.from({ length: 256 }, (_, i) => {
  let count = 0;
  for (; i; i &= i - 1) count++;
  return count;
});
let templates: Uint8Array | undefined;

function components(mask: Uint8Array, width: number, height: number): Box[] {
  const seen = new Uint8Array(mask.length);
  const result: Box[] = [];
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const first = y * width + x;
      if (!mask[first] || seen[first]) continue;
      const queue = [first];
      seen[first] = 1;
      let x0 = x, x1 = x, y0 = y, y1 = y;
      for (let i = 0; i < queue.length; i++) {
        const pixel = queue[i]!;
        const cx = pixel % width;
        const cy = Math.floor(pixel / width);
        x0 = Math.min(x0, cx);
        x1 = Math.max(x1, cx);
        y0 = Math.min(y0, cy);
        y1 = Math.max(y1, cy);
        for (const next of [
          cx + 1 < width ? pixel + 1 : -1,
          cx > 0 ? pixel - 1 : -1,
          cy + 1 < height ? pixel + width : -1,
          cy > 0 ? pixel - width : -1,
        ]) {
          if (mask[next] && !seen[next]) {
            seen[next] = 1;
            queue.push(next);
          }
        }
      }
      const boxHeight = y1 - y0 + 1;
      if (queue.length >= 12 && x1 - x0 < 20 && boxHeight >= 8 && boxHeight <= 28) {
        result.push({ x0, x1, y0, y1 });
      }
    }
  }
  return result.sort((a, b) => a.x0 - b.x0);
}

function splitFour(mask: Uint8Array, width: number, height: number): Box[] {
  const top = new Int32Array(width).fill(height);
  const bottom = new Int32Array(width).fill(-1);
  let left = width;
  let right = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      if (top[x] === height) top[x] = y;
      bottom[x] = y;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  const span = right - left + 1;
  const boxes: Box[] = [];
  for (let i = 0; i < 4; i++) {
    const x0 = left + Math.floor(span * i / 4);
    const x1 = left + Math.floor(span * (i + 1) / 4) - 1;
    let y0 = height;
    let y1 = -1;
    for (let x = x0; x <= x1; x++) {
      y0 = Math.min(y0, top[x]!);
      y1 = Math.max(y1, bottom[x]!);
    }
    if (y1 < 0) return [];
    boxes.push({ x0, x1, y0, y1 });
  }
  return boxes;
}

export function digitFeatures(mask: Uint8Array, width: number, height: number, box: Box): Uint8Array {
  const x0 = Math.max(0, box.x0 - 1);
  const y0 = Math.max(0, box.y0 - 1);
  const w = Math.min(width, box.x1 + 2) - x0;
  const h = Math.min(height, box.y1 + 2) - y0;
  const packed = new Uint8Array(tw * th / 8);
  const dx = w / tw, dy = h / th;
  // Match Pillow's incremental coordinates, including its rounding at pixel boundaries.
  for (let y = 0, yy = dy * 0.5; y < th; y++, yy += dy) {
    const row = (y0 + Math.floor(yy)) * width;
    for (let x = 0, xx = dx * 0.5; x < tw; x++, xx += dx) {
      if (!mask[row + x0 + Math.floor(xx)]) continue;
      const i = y * tw + x;
      packed[i >> 3] = packed[i >> 3]! | (1 << (i & 7));
    }
  }
  return packed;
}

function predict(feature: Uint8Array): number {
  // Rank by (Hamming distance, digit); keep the five closest templates.
  const top = [Infinity, Infinity, Infinity, Infinity, Infinity];
  const data = templates ??= decodeBase64(TEMPLATE_DATA);
  const stride = feature.length + 1;
  for (let offset = 0; offset < data.length; offset += stride) {
    let distance = 0;
    for (let i = 0; i < feature.length; i++) distance += popcount[feature[i]! ^ data[offset + 1 + i]!]!;
    const score = distance * 10 + data[offset]!;
    const index = top.findIndex(value => score < value);
    if (index < 0) continue;
    top.splice(index, 0, score);
    top.pop();
  }
  const votes = new Uint8Array(10);
  for (const score of top) votes[score % 10] = votes[score % 10]! + 1;
  const highest = Math.max(...votes);
  const winner = votes.indexOf(highest);
  return winner === votes.lastIndexOf(highest) ? winner : top[0]! % 10;
}

/** Four-digit CAS image. Pixels are raw 8-bit grayscale in row-major order. */
export function solveGray(pixels: Uint8Array, width: number, height: number): string | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 10 || height < 10 || width > 2000 || height > 2000 || pixels.length !== width * height) return null;
  // The host supplies grayscale, so RGB near-black is approximated by luma < 50.
  const mask = pixels.map(value => Number(value < 50));
  let boxes = components(mask, width, height);
  if (boxes.length !== 4) boxes = splitFour(mask, width, height);
  return boxes.length === 4 ? boxes.map(box => predict(digitFeatures(mask, width, height, box))).join('') : null;
}
