/** Offline BC3 microbenchmarks. Run with Node and esbuild on NODE_PATH or the workspace path. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { checkedTicket } from '../../src/campus/index.ts';
import { parseHtml } from '../../src/html/index.ts';
import { decodeBase64 } from '../../src/network/public-http.ts';
import { parseCollegeList } from '../../src/notices/college.ts';
import { parseOaDetail } from '../../src/notices/oa.ts';
import { requireRows } from '../../src/rooms/emap.ts';
import { parseRoom } from '../../src/rooms/index.ts';
import { summarizeRelease } from '../../src/update/index.ts';

const { buildSync } = createRequire(import.meta.url)('esbuild') as typeof import('esbuild');
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const modules = ['html', 'notices', 'rooms', 'academic', 'campus', 'network', 'update'];
const opts = { absWorkingDir: root, minify: true, bundle: true, write: false, format: 'esm', target: 'es2017' } as const;
const size = (input: Uint8Array) => ({ min: input.length, gzip: gzipSync(input, { level: 9 }).length,
  brotli: brotliCompressSync(input, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length });

for (const name of modules) {
  const js = buildSync({ ...opts, entryPoints: [`packages/core/src/${name}/index.ts`] }).outputFiles![0]!.contents;
  console.log(name, size(js));
}
const inputs = modules.map(m => `export * from "./packages/core/src/${m}/index.ts";`).join('\n');
const all = buildSync({ ...opts, stdin: { contents: inputs, resolveDir: root } }).outputFiles![0]!.contents;
console.log('combined', size(all));

const fixture = (name: string) => readFileSync(new URL('../../../../tests/fixtures/' + name, import.meta.url), 'utf8');
const oa = fixture('oa/detail_71711774.html');
const college = fixture('college/csw_xytz.html');
const encoded = Buffer.from(college).toString('base64');
const rooms = JSON.parse(fixture('replay/rooms_rows.json')) as Record<string, unknown>[];
const academic = { datas: { byscjd: { rows: [{ ZS: 100, YWCS: 42 }] } } };
const release = { tag_name: 'v2.2.1', body: '示例', draft: false, prerelease: false };
const service = 'https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do';

function measure(label: string, fn: () => unknown, inner = 1, rounds = 1000) {
  for (let i = 0; i < 100; i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const t = performance.now();
    for (let j = 0; j < inner; j++) fn();
    samples.push((performance.now() - t) / inner);
  }
  samples.sort((a, b) => a - b);
  console.log(label, { medianMs: Number(samples[Math.floor(rounds * 0.5)]!.toFixed(5)),
    p95Ms: Number(samples[Math.floor(rounds * 0.95)]!.toFixed(5)) });
}
measure(`HTML DOM (${Buffer.byteLength(oa)} B)`, () => parseHtml(oa));
measure(`OA detail and cleanup (${Buffer.byteLength(oa)} B)`, () => parseOaDetail(oa));
measure(`College list (${Buffer.byteLength(college)} B)`, () => parseCollegeList(college, 'college:csw-xytz'));
measure(`Rooms (${rooms.length} rows)`, () => rooms.map(row => parseRoom(row, '01')));
measure('Academic progress (1 row)', () => requireRows(academic, 'byscjd'), 100);
measure('Campus CAS Location', () => checkedTicket(service + '?ticket=ST-test', service), 100);
measure(`Public HTTP Base64 (${Buffer.byteLength(college)} B decoded)`, () => decodeBase64(encoded));
measure('Update release metadata', () => summarizeRelease(release, '2.1.0'), 100);
