// TPASS des.js 的 strEnc / strDec（Guapo DES 2006 移植，见 jlu_toolkit/des_tpass.py 与 inventory/core.md §3.2）。
// 明文/密钥按 4 个 UTF-16 码元一块（每码元 16 bit 大端），每块依次用 key1、key2、key3 的全部密钥块做单 DES 加密（E-E-E），
// 输出大写十六进制。模拟器用 strDec 还原 rsa 字段 = username + password + lt。
const PC2 = [14,17,11,24,1,5,3,28,15,6,21,10,23,19,12,4,26,8,16,7,27,20,13,2,41,52,31,37,47,55,30,40,51,45,33,48,44,49,39,56,34,53,46,42,50,36,29,32];
const SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
const IP = [58,50,42,34,26,18,10,2,60,52,44,36,28,20,12,4,62,54,46,38,30,22,14,6,64,56,48,40,32,24,16,8,57,49,41,33,25,17,9,1,59,51,43,35,27,19,11,3,61,53,45,37,29,21,13,5,63,55,47,39,31,23,15,7];
const FP = [40,8,48,16,56,24,64,32,39,7,47,15,55,23,63,31,38,6,46,14,54,22,62,30,37,5,45,13,53,21,61,29,36,4,44,12,52,20,60,28,35,3,43,11,51,19,59,27,34,2,42,10,50,18,58,26,33,1,41,9,49,17,57,25];
const E = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
const P = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
const S = [
  [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
  [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
  [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
  [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
  [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
  [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
  [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
  [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11],
];
type Bits = number[];
const perm = (src: Bits, table: number[]) => table.map(i => src[i - 1]!);

/** 4 个码元（不足补 0）→ 64 bit，每码元取低 16 位大端。 */
function blockBits(s: string, off: number): Bits {
  const out: Bits = [];
  for (let i = 0; i < 4; i++) {
    const c = off + i < s.length ? s.charCodeAt(off + i) & 0xffff : 0;
    for (let b = 15; b >= 0; b--) out.push((c >> b) & 1);
  }
  return out;
}
// 注意：des.js 的"PC-1"不是标准表：key[i*8+j] = keyByte[8*(7-j)+i]（i<7），逐字移植 generateKeys。
function subkeys(keyByte: Bits): Bits[] {
  const key: Bits = new Array(56).fill(0);
  for (let i = 0; i < 7; i++) for (let j = 0; j < 8; j++) key[i * 8 + j] = keyByte[8 * (7 - j) + i]!;
  let c = key.slice(0, 28), d = key.slice(28);
  return SHIFTS.map(n => { c = c.slice(n).concat(c.slice(0, n)); d = d.slice(n).concat(d.slice(0, n)); return perm(c.concat(d), PC2); });
}
function des(block: Bits, ks: Bits[]): Bits {
  const b = perm(block, IP); let l = b.slice(0, 32), r = b.slice(32);
  for (const k of ks) {
    const x = perm(r, E).map((v, i) => v ^ k[i]!);
    const f: Bits = [];
    for (let s = 0; s < 8; s++) {
      const o = s * 6;
      const row = (x[o]! << 1) | x[o + 5]!, col = (x[o + 1]! << 3) | (x[o + 2]! << 2) | (x[o + 3]! << 1) | x[o + 4]!;
      const v = S[s]![row * 16 + col]!;
      f.push((v >> 3) & 1, (v >> 2) & 1, (v >> 1) & 1, v & 1);
    }
    const pf = perm(f, P);
    const nr = l.map((v, i) => v ^ pf[i]!); l = r; r = nr;
  }
  return perm(r.concat(l), FP);
}
const keyBlocks = (key: string) => { const out: Bits[][] = []; for (let i = 0; i < Math.max(key.length, 1); i += 4) out.push(subkeys(blockBits(key, i))); return key ? out : []; };
const toHex = (b: Bits) => { let s = ''; for (let i = 0; i < 64; i += 4) s += ((b[i]! << 3) | (b[i + 1]! << 2) | (b[i + 2]! << 1) | b[i + 3]!).toString(16); return s.toUpperCase(); };

export function strEnc(data: string, k1: string, k2: string, k3: string): string {
  if (!data) return '';
  const ks = [...keyBlocks(k1), ...keyBlocks(k2), ...keyBlocks(k3)];
  let out = '';
  for (let i = 0; i < data.length; i += 4) { let b = blockBits(data, i); for (const k of ks) b = des(b, k); out += toHex(b); }
  return out;
}
export function strDec(hex: string, k1: string, k2: string, k3: string): string {
  if (!/^(?:[0-9A-Fa-f]{16})+$/.test(hex)) throw new Error('rsa 不是 16 位十六进制块序列');
  const ks = [...keyBlocks(k1), ...keyBlocks(k2), ...keyBlocks(k3)].reverse().map(k => k.slice().reverse());
  let out = '';
  for (let i = 0; i < hex.length; i += 16) {
    let b: Bits = []; for (const ch of hex.slice(i, i + 16)) { const v = parseInt(ch, 16); b.push((v >> 3) & 1, (v >> 2) & 1, (v >> 1) & 1, v & 1); }
    for (const k of ks) b = des(b, k);
    for (let c = 0; c < 4; c++) { let v = 0; for (let j = 0; j < 16; j++) v = (v << 1) | b[c * 16 + j]!; if (v) out += String.fromCharCode(v); }  // 丢弃 0 码元（补位）
  }
  return out;
}
