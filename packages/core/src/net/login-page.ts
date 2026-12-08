import { tokenize } from '../html/index.ts';

export function hasLoginForm(text: string, casOnly = false): boolean {
  const head = text.slice(0, 8192).replace(/^\s+/, '');
  if (!head.includes('<') || head.startsWith('{') || head.startsWith('[')) return false;
  let inForm = false;
  for (const token of tokenize(head)) {
    if (token.type === 'end' && token.tag === 'form') inForm = false;
    if (token.type !== 'start') continue;
    if (token.tag === 'form') inForm = !token.selfClosing && (!casOnly || token.attrs.id?.toLowerCase() === 'loginform');
    if (inForm && token.tag === 'input') {
      const type = token.attrs.type?.toLowerCase();
      if (type === 'password' || casOnly && type !== 'hidden' && /^(?:wxcode|captcha|code)$/i.test(token.attrs.name ?? token.attrs.id ?? '')) return true;
    }
  }
  return false;
}
