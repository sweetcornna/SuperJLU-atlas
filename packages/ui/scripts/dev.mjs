#!/usr/bin/env node
// 开发：esbuild watch + 本地静态服务（仅 127.0.0.1）。改动后手动刷新（CSP 禁止内联脚本，不注入热更新脚本）。
// 常用地址参数：?platform=ios|android|macos|windows|linux&scheme=dark&seed=student|demo|empty|loading|error|noterm&now=2026-10-27T10:20:00%2B08:00
import { context } from 'esbuild';
import { options, writeHtml, DIST } from './build.mjs';

const port = +(process.argv.find(a => a.startsWith('--port='))?.slice(7) ?? 5173);
const core = process.argv.find(a => a.startsWith('--core='))?.slice(7) ?? 'fake';
writeHtml();
const ctx = await context({ ...options({ dev: true, core, mock: true }), logLevel: 'info' });
await ctx.watch();
const { hosts, port: p } = await ctx.serve({ servedir: DIST, host: '127.0.0.1', port });
console.log(`SuperJLU UI 开发服务：http://${hosts[0]}:${p}/  （core=${core}，Ctrl+C 退出）`);
