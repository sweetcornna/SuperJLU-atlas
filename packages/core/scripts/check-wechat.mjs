import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

// ES2017 output with the Promise and Symbol support in JavaScriptCore on iOS 12
// and V8 with the ES2017 feature set. esbuild lowers syntax, not built-in calls.
const newerGlobals = new Set(['globalThis', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'WeakRef', 'FinalizationRegistry', 'structuredClone']);
const newerMembers = new Set(['flat', 'flatMap', 'matchAll', 'replaceAll', 'trimStart', 'trimEnd', 'fromEntries',
  'allSettled', 'any', 'withResolvers', 'findLast', 'findLastIndex', 'toSpliced', 'toReversed', 'toSorted', 'groupBy']);

export function checkWechat(code, name) {
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.ES2017, true, ts.ScriptKind.JS);
  const invalid = new Set(file.parseDiagnostics.map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n')));
  function regexp(pattern, flags) {
    if (/\\[pP]\{|\(\?<|\(\?[ims-]/.test(pattern) || /[dsv]/.test(flags)) invalid.add('正则表达式 /' + pattern + '/' + flags);
  }
  function visit(node) {
    if (ts.isIdentifier(node) && newerGlobals.has(node.text)) invalid.add(node.text);
    if (ts.isBigIntLiteral(node)) invalid.add('BigInt 字面量');
    if (ts.isRegularExpressionLiteral(node)) {
      const end = node.text.lastIndexOf('/');
      regexp(node.text.slice(1, end), node.text.slice(end + 1));
    }
    if (ts.isPropertyAccessExpression(node) && newerMembers.has(node.name.text)) invalid.add('.' + node.name.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && newerMembers.has(node.argumentExpression.text)) {
      invalid.add('[' + node.argumentExpression.text + ']');
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const target = node.expression;
      if (ts.isPropertyAccessExpression(target) && ['at', 'with'].includes(target.name.text)) invalid.add('.' + target.name.text + '()');
      if (ts.isIdentifier(target) && target.text === 'RegExp') {
        const [pattern, flags] = node.arguments ?? [];
        if (pattern && ts.isStringLiteral(pattern)) regexp(pattern.text, flags && ts.isStringLiteral(flags) ? flags.text : '');
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (invalid.size) throw new Error(name + ' 使用了微信兼容目标以外的 API 或正则：' + [...invalid].join('、'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const file of process.argv.slice(2)) {
    checkWechat(await readFile(file, 'utf8'), file);
    console.log(file + ' 微信兼容扫描通过');
  }
}
