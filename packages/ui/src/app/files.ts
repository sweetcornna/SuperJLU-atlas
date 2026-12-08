// 交给宿主 file.save 的文件名（UI4-P2-1）：四个原生宿主对文件名的要求不同——Apple / Linux / Android 拒绝带 / 的名字，
// Windows 的 IFileSaveDialog 只保留最后一个分隔符之后的部分。这里统一换掉各平台的非法字符，名字始终合法、非空、长度有限。
const ILLEGAL = /[\/\\:*?"<>|\u0000-\u001f\u007f]/g;
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** 去掉孤立的代理项（不用正则后行断言：iOS 16.0–16.3 的 JavaScriptCore 不支持，整个首屏块会解析失败）。 */
function wellFormed(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { out += s[i]! + s[i + 1]!; i++; }
      continue;
    }
    if (c < 0xdc00 || c > 0xdfff) out += s[i]!;
  }
  return out;
}

/** name：不含扩展名的主名；ext：扩展名（不带点）。主名最多 max 个字符（按码点计）。 */
export function safeFileName(name: string, ext: string, max = 80): string {
  let s = wellFormed(String(name ?? '')).replace(ILLEGAL, '-').replace(/\s+/g, ' ');
  s = s.replace(/^[\s.]+|[\s.]+$/g, '');
  s = [...s].slice(0, max).join('').replace(/[\s.]+$/, '');
  if (!s) s = 'SuperJLU';
  if (WIN_RESERVED.test(s)) s += '-';
  return s + '.' + ext.replace(/[^a-z0-9]/gi, '');
}
