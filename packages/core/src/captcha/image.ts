import type { HostBridge } from '../host.ts';
import { decodeBase64, encodeBase64 } from '../net/response.ts';
import { solveGray } from './solver.ts';

function dimensions(bytes: Uint8Array): [number, number] | undefined {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && data.getUint32(0) === 0x89504e47 && data.getUint32(4) === 0x0d0a1a0a &&
      data.getUint32(12) === 0x49484452) {
    return [data.getUint32(16), data.getUint32(20)];
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  let pos = 2;
  while (pos + 3 < bytes.length && bytes[pos++] === 0xff) {
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++]!;
    if (marker === 0xd9 || marker === 0xda || pos + 2 > bytes.length) return;
    const length = data.getUint16(pos);
    if (length < 2 || pos + length > bytes.length) return;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 7) {
      return [data.getUint16(pos + 5), data.getUint16(pos + 3)];
    }
    pos += length;
  }
}

export function captchaDimensions(bytes: Uint8Array): [number, number] | undefined {
  const size = bytes.length >= 200 ? dimensions(bytes) : undefined;
  return size && size.every(value => value >= 10 && value <= 2000) ? size : undefined;
}

export async function solveImage(image: HostBridge['image'], bytes: Uint8Array): Promise<string | null> {
  if (!captchaDimensions(bytes)) return null;
  const { width, height, pixels } = await image.decodeGray(encodeBase64(bytes));
  return solveGray(decodeBase64(pixels), width, height);
}
