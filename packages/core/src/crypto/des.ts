import { DES } from './des-tables.ts';

type Schedule = number[][];

function utf16Block(text: string, offset: number): number[] {
  const bits: number[] = [];
  for (let i = offset; i < offset + 4; i++) {
    const unit = text.charCodeAt(i) || 0;
    for (let bit = 15; bit >= 0; bit--) bits.push((unit >>> bit) & 1);
  }
  return bits;
}

function permute(bits: number[], positions: number[]): number[] {
  return positions.map(i => bits[i]!);
}

function schedule(bits: number[]): Schedule {
  let key = permute(bits, DES.pc1);
  return DES.shifts.map(shift => {
    const left = key.slice(0, 28);
    const right = key.slice(28);
    key = left.slice(shift).concat(left.slice(0, shift), right.slice(shift), right.slice(0, shift));
    return permute(key, DES.pc2);
  });
}

function transform(block: number[], keys: Schedule): number[] {
  const initial = permute(block, DES.ip);
  let left = initial.slice(0, 32);
  let right = initial.slice(32);
  for (const key of keys) {
    const expanded = DES.expand.map((position, i) => right[position]! ^ key[i]!);
    const substituted: number[] = [];
    for (let i = 0; i < 8; i++) {
      const p = i * 6;
      const row = expanded[p]! * 2 + expanded[p + 5]!;
      const column = expanded[p + 1]! * 8 + expanded[p + 2]! * 4 + expanded[p + 3]! * 2 + expanded[p + 4]!;
      const value = DES.sboxes[i]![row]![column]!;
      for (let bit = 3; bit >= 0; bit--) substituted.push((value >>> bit) & 1);
    }
    const next = DES.p.map((position, i) => substituted[position]! ^ left[i]!);
    left = right;
    right = next;
  }
  return permute(right.concat(left), DES.fp);
}

function schedules(strings: string[]): Schedule[] {
  const result: Schedule[] = [];
  for (const key of strings) {
    for (let i = 0; i < key.length; i += 4) result.push(schedule(utf16Block(key, i)));
  }
  return result;
}

const HEX = '0123456789ABCDEF';

// TPASS uses consecutive DES encryptions on zero-padded UTF-16 blocks.
export function strEnc(text: string, first = '1', second = '2', third = '3'): string {
  const keys = schedules([first, second, third]);
  let result = '';
  for (let i = 0; i < text.length; i += 4) {
    let block = utf16Block(text, i);
    for (const key of keys) block = transform(block, key);
    for (let j = 0; j < block.length; j += 4) {
      result += HEX[block[j]! * 8 + block[j + 1]! * 4 + block[j + 2]! * 2 + block[j + 3]!]!;
    }
  }
  return result;
}

export function strDec(hex: string, first = '1', second = '2', third = '3'): string {
  if (hex.length % 16 || /[^0-9a-f]/i.test(hex)) throw new RangeError('无效的 TPASS 密文');
  const keys = schedules([first, second, third]).reverse().map(key => key.reverse());
  let result = '';
  for (let i = 0; i < hex.length; i += 16) {
    let block: number[] = [];
    for (const digit of hex.slice(i, i + 16)) {
      const number = Number.parseInt(digit, 16);
      for (let bit = 3; bit >= 0; bit--) block.push((number >>> bit) & 1);
    }
    for (const key of keys) block = transform(block, key);
    for (let j = 0; j < block.length; j += 16) {
      let unit = 0;
      for (let bit = j; bit < j + 16; bit++) unit = (unit << 1) | block[bit]!;
      if (unit) result += String.fromCharCode(unit);
    }
  }
  return result;
}
