// 考试页纯逻辑与 .ics 生成：ui-B13（倒计时按开始时间判"已结束"、不随时间刷新）的复现与回归；ICS 转义/折行的性质测试（种子可复现）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { examTimes, examView, sortExams } from '../../src/pages/exams/logic.ts';
import { examsIcs, escapeText, fold, trigger, utf8Base64 } from '../../src/pages/exams/ics.ts';
import { safeFileName } from '../../src/app/files.ts';
import type { Exam } from '../../src/types.ts';
import { rng } from './prng.ts';

const at = (iso: string) => new Date(iso + '+08:00');
const X = (o: Partial<Exam>): Exam => ({ id: 'x', name: '数据结构', date: '2026-11-03', start: '2026-11-03T08:00', end: '2026-11-03T10:00', place: '逸夫楼A101', status: 'upcoming', ...o });

/** v1 ui_page.py:638 cd(e) 的行为（用开始时间判定"已结束"） */
function v1cd(e: Exam, now: Date): string {
  if (!e.start) return '?待定';
  const ms = examTimes(e)!.start - now.getTime();
  if (ms <= 0) return '✓已结束';
  return ms >= 86_400_000 ? Math.floor(ms / 86_400_000) + '天' : Math.ceil(ms / 3_600_000) + '小时';
}

test('ui-B13 复现：v1 在考试进行中（已开考、未结束）就显示"已结束"', () => {
  const e = X({}), now = at('2026-11-03T09:00:00');
  assert.equal(v1cd(e, now), '✓已结束', 'v1 的错误行为');
  const v = examView(e, now);
  assert.equal(v.phase, 'ongoing');
  assert.equal(v.big, '进行中');
  assert.equal(v.unit, '还剩 60 分钟');
});

test('ui-B13：阶段与倒计时随"现在"变化（页面用分钟时钟重算，不再停在渲染那一刻）', () => {
  const e = X({});
  const seq = ['2026-10-27T10:20:00', '2026-11-01T20:00:00', '2026-11-02T08:00:00', '2026-11-03T05:30:00', '2026-11-03T07:01:00', '2026-11-03T07:59:30', '2026-11-03T08:00:00', '2026-11-03T09:59:00', '2026-11-03T10:00:00']
    .map(t => { const v = examView(e, at(t)); return [v.phase, v.big, v.unit]; });
  assert.deepEqual(seq, [
    ['upcoming', '7', '天后'], ['upcoming', '2', '天后'], ['upcoming', '明天', '08:00'], ['upcoming', '2', '小时后'],
    ['upcoming', '59', '分钟后'], ['upcoming', '1', '分钟后'], ['ongoing', '进行中', '还剩 120 分钟'], ['ongoing', '进行中', '还剩 1 分钟'], ['finished', '已结束', '11月3日 周二'],
  ]);
});

test('时间解析：真实核心的完整日期时间与 HH:MM + date 两种写法等价；缺开始时间 = 待定；缺结束 = 开始 + 2 小时', () => {
  const a = examTimes(X({})), b = examTimes(X({ start: '08:00', end: '10:00' }));
  assert.deepEqual(a, b);
  assert.equal(a!.start, Date.parse('2026-11-03T08:00:00+08:00'));
  assert.equal(examTimes(X({ start: null, end: null })), null);
  assert.equal(examTimes(X({ date: null, start: '08:00' })), null, '只有钟点没有日期 → 待定');
  const noEnd = examTimes(X({ end: null }))!;
  assert.equal(noEnd.hasEnd, false);
  assert.equal(noEnd.end - noEnd.start, 7_200_000);
  const v = examView(X({ start: null, end: null }), at('2026-10-27T10:00:00'));
  assert.deepEqual([v.phase, v.big, v.when], ['unscheduled', '待定', '11月3日 周二 · 时间待定']);
  assert.equal(examView(X({ date: null, start: null, end: null }), at('2026-10-27T10:00:00')).when, '时间待定');
  assert.equal(examView(X({}), at('2026-10-27T10:00:00')).when, '11月3日 周二 08:00–10:00');
});

test('与设备时区无关（TZ=America/Los_Angeles/UTC 下同样按上海时间）', () => {
  const v = examView(X({}), new Date(Date.UTC(2026, 10, 2, 16, 30)));  // = 上海 11月3日 00:30
  assert.deepEqual([v.phase, v.big, v.unit, v.today], ['upcoming', '7', '小时后', true]);
});

test('排序：进行中 → 即将（开考早的在前）→ 待定 → 已结束（最近的在前）', () => {
  const now = at('2026-11-03T09:00:00');
  const list = [
    X({ id: 'done-old', name: 'A', date: '2026-10-17', start: '2026-10-17T13:30', end: '2026-10-17T15:30' }),
    X({ id: 'tbd', name: 'B', date: null, start: null, end: null }),
    X({ id: 'later', name: 'C', date: '2027-01-06', start: '2027-01-06T09:00', end: '2027-01-06T11:00' }),
    X({ id: 'now', name: 'D' }),
    X({ id: 'soon', name: 'E', date: '2026-12-28', start: '2026-12-28T13:30', end: '2026-12-28T15:30' }),
    X({ id: 'done-new', name: 'F', date: '2026-11-01', start: '2026-11-01T08:00', end: '2026-11-01T10:00' }),
  ].map(e => examView(e, now));
  assert.deepEqual(sortExams(list).map(v => v.exam.id), ['now', 'soon', 'later', 'tbd', 'done-new', 'done-old']);
});

const unfold = (s: string) => s.replace(/\r\n /g, '');
const unescape = (s: string) => s.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));

test('ICS：结构、跳过待定与已结束、提醒、稳定 UID、CRLF', () => {
  const now = at('2026-10-27T10:20:00');
  const exams = [X({ id: 'e1', kind: '期中考试', seat: '23' }), X({ id: 'e2', name: '大学英语', date: null, start: null, end: null }), X({ id: 'e3', name: '概率论', date: '2026-10-17', start: '2026-10-17T13:30', end: '2026-10-17T15:30' })];
  const r = examsIcs(exams, now);
  assert.deepEqual([r.count, r.skipped], [1, 2]);
  assert.ok(r.ics.startsWith('BEGIN:VCALENDAR\r\n') && r.ics.endsWith('END:VCALENDAR\r\n'));
  assert.doesNotMatch(r.ics.replace(/\r\n/g, ''), /[\r\n]/, '只有 CRLF');
  const body = unfold(r.ics);
  assert.match(body, /DTSTART;TZID=Asia\/Shanghai:20261103T080000/);
  assert.match(body, /DTEND;TZID=Asia\/Shanghai:20261103T100000/);
  assert.match(body, /SUMMARY:考试：数据结构（期中考试）/);
  assert.match(body, /LOCATION:逸夫楼A101 · 座位 23/);
  assert.equal((body.match(/BEGIN:VALARM/g) ?? []).length, 2);
  assert.match(body, /TRIGGER:-P1D/); assert.match(body, /TRIGGER:-PT1H/);
  assert.equal(examsIcs(exams, at('2026-10-28T00:00:00')).ics.match(/UID:[^\r]+/)![0], r.ics.match(/UID:[^\r]+/)![0], 'UID 稳定');
  assert.equal(examsIcs(exams, now, { includeFinished: true }).count, 2);
  assert.deepEqual([trigger(1440), trigger(60), trigger(15), trigger(2880)], ['-P1D', '-PT1H', '-PT15M', '-P2D']);
});

test('ICS 性质测试：任意课名/地点/类型（中文、emoji、逗号分号反斜杠换行）→ 每行 ≤ 75 字节，反折行反转义后与原文一致', () => {
  const pool = ['数', '据', '结构', ',', ';', '\\', '\n', '\r\n', ' ', 'a', 'Z', '0', '🎓', '𝒳', '（', '）', ':', '"', 'é', '\t'];
  for (const seed of [1, 2, 3, 42, 2026]) {
    const r = rng(seed);
    const str = (n: number) => Array.from({ length: Math.floor(r() * n) }, () => pool[Math.floor(r() * pool.length)]).join('');
    for (let i = 0; i < 200; i++) {
      const name = str(60) || '课', place = str(40), kind = r() < 0.5 ? str(10) : undefined;
      const e = X({ id: 'p' + i, name, place: place || '待定', ...(kind ? { kind } : {}) });
      const { ics } = examsIcs([e], at('2026-10-27T10:00:00'), { alarms: [] });
      for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, `seed ${seed}#${i} 行超长：${line}`);
      const lines = unfold(ics).split('\r\n');
      const summary = lines.find(l => l.startsWith('SUMMARY:'))!.slice(8);
      const nl = (s: string) => s.replace(/\r\n|\r/g, '\n'); // iCalendar 文本只有 \\n 一种换行
      assert.equal(unescape(summary), nl('考试：' + name + (kind ? `（${kind}）` : '')), `seed ${seed}#${i}`);
      const loc = lines.find(l => l.startsWith('LOCATION:'));
      if (place && place !== '待定') assert.equal(unescape(loc!.slice(9)), nl(place));
    }
  }
});

test('fold / escapeText / utf8Base64 边界', () => {
  assert.equal(fold('a'.repeat(75)), 'a'.repeat(75));
  assert.equal(fold('a'.repeat(76)), 'a'.repeat(75) + '\r\n a');
  assert.equal(fold('中'.repeat(26)), '中'.repeat(25) + '\r\n 中', '25×3=75 字节');
  assert.equal(escapeText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  assert.equal(Buffer.from(utf8Base64('考试 ✓ 🎓'), 'base64').toString('utf8'), '考试 ✓ 🎓');
});


// ---------- UI4-P2-1：导出文件名里不能带路径分隔符等非法字符 ----------
const BAD = /[\/\\:*?"<>|\u0000-\u001f\u007f]/;
test('UI4-P2-1 课程名带 / 时，考试日历的文件名不含路径分隔符（Apple/Linux/Android 宿主会拒绝，Windows 会截断）', () => {
  const n = safeFileName('SuperJLU-考试-C/C++程序设计', 'ics');
  assert.doesNotMatch(n, BAD);
  assert.match(n, /^SuperJLU-考试-C-C\+\+程序设计\.ics$/);
  assert.equal(safeFileName('a\\b:c*d?e"f<g>h|i', 'ics'), 'a-b-c-d-e-f-g-h-i.ics');
  assert.equal(safeFileName('  ..', 'ics'), 'SuperJLU.ics', '只剩点和空格时回落到默认名');
  assert.equal(safeFileName('CON', 'ics'), 'CON-.ics', 'Windows 保留设备名');
  assert.equal(safeFileName('x'.repeat(300), 'ics').length, 80 + 4, '主名最多 80 个字符');
});

test('UI4-P2-1 文件名性质测试：任意名字（含控制字符、代理项、emoji）都变成合法且非空的文件名', () => {
  const r = rng(7);
  const alphabet = ['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\u0000', '\u001f', '\u007f', '.', ' ', 'a', '数', '\uD83D\uDE00', '\uD800', 'C', '+', '-', '（', '）'];
  for (let i = 0; i < 5000; i++) {
    let s = '';
    const n = Math.floor(r() * 30);
    for (let k = 0; k < n; k++) s += alphabet[Math.floor(r() * alphabet.length)];
    const f = safeFileName(s, 'ics');
    assert.doesNotMatch(f, BAD, JSON.stringify(s));
    assert.ok(f.endsWith('.ics') && f.length > 4);
    assert.ok(!/^[. ]/.test(f) && !/[. ]\.ics$/.test(f), JSON.stringify(f));
    assert.ok([...f].length <= 84);
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(f), '不留孤立代理项');
  }
});

// ---------- UI4-P3-8：改期后再次导入不应在日历里多出一条 ----------
test('UI4-P3-8 考试改期：UID 只由考试 id 决定（同一场考试改时间后 UID 不变），SEQUENCE 随导出时间递增', () => {
  const now1 = at('2026-10-27T10:00:00'), now2 = at('2026-10-30T10:00:00');
  const a = examsIcs([X({ id: 'KSRW-1' })], now1).ics;
  const b = examsIcs([X({ id: 'KSRW-1', date: '2026-11-05', start: '2026-11-05T14:00', end: '2026-11-05T16:00' })], now2).ics;
  const uid = (s: string) => /UID:(.+)/.exec(s)![1];
  const seq = (s: string) => +/SEQUENCE:(\d+)/.exec(s)![1]!;
  assert.equal(uid(a), uid(b));
  assert.ok(seq(b) > seq(a));
  assert.notEqual(uid(examsIcs([X({ id: 'KSRW-2' })], now1).ics), uid(a), '不同考试 UID 不同');
});
