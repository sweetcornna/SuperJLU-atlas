import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { runCli } from '../../src/cli/index.ts';
import { parseArgs } from '../../src/cli/args.ts';
import { range } from '../../src/cli/views.ts';
import { parseOaList } from '../../src/notices/oa.ts';
import { fakeSuperJLU } from '../mcp/fake.ts';

async function cli(app, argv, prompt?) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(app, argv, { out: s => stdout.push(s), err: s => stderr.push(s), prompt });
  return { code, stdout: stdout.join(''), stderr: stderr.join('') };
}

async function json(app, argv, code = 0) {
  const result = await cli(app, [...argv, '--json']);
  assert.equal(result.code, code, result.stderr || result.stdout);
  assert.equal(result.stdout.trimEnd().split('\n').length, 1);
  return JSON.parse(result.stdout);
}

test('中文帮助、版本与未知命令，机器输出为一行 JSON', async () => {
  const { app } = fakeSuperJLU();
  assert.match((await cli(app, ['--help'])).stdout, /用法.*superjlu/u);
  assert.match((await cli(app, ['sync', '--help'])).stdout, /--force-login/u);
  assert.equal((await json(app, ['--version'])).version, '2.0.0');
  assert.equal((await json(app, ['unknown-command'], 2)).error.code, 2);
  assert.equal((await json(app, ['today', '--date'], 2)).error.code, 2);
  assert.equal((await cli(app, ['--json', 'status'])).code, 0);
  assert.equal((await cli(app, ['route', '--json', '--json'])).code, 2);
});

test('F-5：CLI 错误输出同样去除控制字符', async () => {
  const { app } = fakeSuperJLU();
  app.schedule.day = () => { throw new Error('坏\u001b]52;c;ZXZpbA==\u0007数据'); };
  const result = await cli(app, ['today', '--date', '2026-09-09']);
  assert.notEqual(result.code, 0);
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(result.stderr), JSON.stringify(result.stderr));
  assert.match(result.stderr, /坏/);
});

test('F-5：终端课表和通知列表去除控制字符，JSON 保留原值', async () => {
  const { app } = fakeSuperJLU();
  const controls = '\u001b\u0007\u009b\r';
  const day = app.schedule.day('2026-09-09');
  app.schedule.day = () => day.map(row => ({ ...row, name: '课程' + controls + '名' }));
  const [notice] = parseOaList('<a class="font14" href="getInformation.action?id=1">通知&#27;&#7;标题</a>', new Date()).items;
  assert.ok(notice);
  const original = app.notices.search('')[0]!;
  app.notices.search = () => [{ ...original, title: notice.title }, { ...original, source: 'college:cs', title: notice.title }];
  for (const [args, expected] of [
    [['today', '--date', '2026-09-09'], '课程名'],
    [['oa', 'notices'], '通知标题'],
    [['college', 'cs'], '通知标题'],
  ] as const) {
    const result = await cli(app, [...args]);
    assert.equal(result.code, 0, result.stderr);
    assert.ok(result.stdout.includes(expected));
    assert.doesNotMatch(result.stdout, /[\u001b\u0007\u009b\r]/);
  }
  assert.equal((await json(app, ['today', '--date', '2026-09-09'])).items[0].name, '课程' + controls + '名');
});

test('登录密码和微信验证码均不回显，图形码由核心自动识别', async () => {
  const { app, calls } = fakeSuperJLU();
  const prompts: [string, boolean | undefined][] = [];
  const answers = ['student', 'fake-password', '111111'];
  const result = await cli(app, ['login', '--save-credentials', '--json'], async (question, secret) => {
    prompts.push([question, secret]);
    return answers.shift()!;
  });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), { username: 'student', route: 'direct' });
  assert.deepEqual(prompts.map(p => p[1]), [false, true, true]);
  assert.match(prompts[2]![0], /智慧吉大/u);
  assert.match(result.stderr, /自动识别图形验证码/u);
  assert.doesNotMatch(result.stderr + result.stdout, /fake-password|111111/u);
  assert.deepEqual(calls.map(call => call.method), ['auth.start', 'auth.sendCode', 'auth.verify']);
  assert.deepEqual(calls[0]?.args, ['student', 'fake-password', true]);

  const vpn = await cli(app, ['login', '--vpn', '--user=student'], async () => answers.shift() ?? '000000');
  assert.equal(vpn.code, 0);
  assert.deepEqual(calls.slice(-3).map(call => call.method), ['vpn.start', 'vpn.sendCode', 'vpn.verify']);
});

test('交互输入取消后调用 auth.cancel，失效与网络失败有不同退出码', async () => {
  const { app, calls, state } = fakeSuperJLU();
  const stopped = await cli(app, ['login', '--user', 'student'], async question => {
    if (question.includes('智慧吉大')) throw new Error('Input closed');
    return 'fake-password';
  });
  assert.equal(stopped.code, 130);
  assert.match(stopped.stderr, /交互输入已结束/u);
  assert.equal(calls.at(-1)?.method, 'auth.cancel');

  state.session.jwxt = 'expired';
  assert.equal((await json(app, ['status'], 3)).needs_login, true);
  assert.equal((await json(app, ['sync'], 3)).error.code, 3);
  assert.equal((await json(app, ['sessions', 'check', 'jwxt'], 3)).jwxt, 'expired');
  app.auth.check = async () => { throw new Error('网络异常'); };
  assert.equal((await json(app, ['status', '--check'], 1)).error.code, 1);
});

test('会话、校园服务、路由以及 fetch → sync 调用冻结接口', async () => {
  const { app, calls, state } = fakeSuperJLU();
  assert.equal((await json(app, ['status'])).jwxt, 'ok');
  assert.equal((await json(app, ['sessions'])).vpn, 'none');
  assert.deepEqual(calls, []);
  state.ready = false;
  assert.equal((await json(app, ['sessions', 'keepalive'])).needs_login, false);
  assert.equal((await json(app, ['sessions', 'clear', 'jwxt', '--forget-password'])).cleared, true);
  assert.equal((await json(app, ['campus']))[0].id, 'lib');
  assert.equal((await json(app, ['campus', 'lib'])).url, 'https://example.test/lib');
  assert.equal((await json(app, ['campus', '--probe'])).items[0].ok, true);
  assert.equal((await json(app, ['route'])).route, 'direct');
  assert.equal((await json(app, ['route', 'webvpn'])).route, 'webvpn');
  assert.equal(state.prefs.route, 'webvpn');
  assert.equal((await json(app, ['fetch', '--what', 'schedule'])).schedule.status, 'ok');
  state.sync.notices = { status: 'error', at: state.sync.notices.at, error: { code: 'offline', message: '离线' } };
  assert.equal((await json(app, ['sync', '--force'], 2)).notices.error.code, 'offline');
  assert.deepEqual(calls, [
    { method: 'init', args: [] },
    { method: 'auth.check', args: [] },
    { method: 'auth.logout', args: [{ forgetPassword: true }] },
    { method: 'campus.jump', args: ['lib'] },
    { method: 'network.check', args: [] },
    { method: 'network.setRoute', args: ['webvpn'] },
    { method: 'sync.module', args: ['schedule'] },
    { method: 'sync.all', args: [{ force: true }] },
  ]);
  state.sync.grades = { status: 'error', at: null, error: { code: 'session-expired', message: '请登录' } };
  assert.equal((await json(app, ['sync', '--what', 'grades'], 3)).grades.error.code, 'session-expired');
});

test('课表、日历、绩点、考试、培养方案、调课走正常命令入口', async () => {
  const { app, calls, state } = fakeSuperJLU();
  const today = await json(app, ['today']);
  assert.equal(today.date, new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10));
  assert.equal((await json(app, ['today', '--week', '2', '--weekday', '3'])).date, '2026-09-09');
  assert.equal((await json(app, ['today', '--date', '2026-02-30'], 2)).error.code, 2);
  const calendar = await cli(app, ['ics', '--reminder-minutes', '15']);
  assert.equal(calendar.code, 0);
  assert.equal(calendar.stdout, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
  assert.equal((await json(app, ['ics'])).ics, calendar.stdout);
  assert.equal(calls.find(call => call.method === 'schedule.exportIcs')?.args[0]?.reminderMinutes, 15);
  assert.equal((await json(app, ['gpa', '--scheme', '我的方案', '--rule=reported', '--term', '2026-1'])).gpa, 3.9);
  app.grades.rules = () => [{ id: 'jlu-new', label: '新版', summary: '规则待核实', verified: false, cohorts: { from: 2026 } }];
  assert.equal((await json(app, ['gpa', '--rule', 'auto'])).rule, 'jlu-new');
  assert.equal((await json(app, ['gpa', '--official'])).items[0].value, '3.9');
  assert.equal((await json(app, ['gpa', '--list-schemes']))[1].id, 'saved-1');
  assert.equal((await json(app, ['gpa', '--list-rules']))[0].verified, false);
  state.exams.push({ ...state.exams[0]!, id: 'later', start: null, end: null, status: 'unscheduled' });
  assert.ok((await json(app, ['exams']))[0].minutesUntil > 0);
  assert.equal((await json(app, ['exams', '--all']))[1].countdown, '时间待定');
  const plan = await json(app, ['plan', '--refresh', '--status', '在修', '--group', '选修']);
  assert.equal(plan.items[0].name, '艺术');
  assert.ok(calls.some(call => call.method === 'sync.module' && call.args[0] === 'plan'));
  assert.equal((await json(app, ['adjustments'])).items[0].id, 'move');
});

test('空教室代码、周次、座位、类型与排序', async () => {
  const { app, calls } = fakeSuperJLU();
  assert.equal((await json(app, ['rooms', '--list-campuses']))[0].id, '01');
  assert.equal((await json(app, ['rooms', '--list-buildings', '--campus', '01']))[0].id, 'b1');
  assert.equal((await json(app, ['rooms', '--list-types']))[0].id, 't1');
  const result = await json(app, ['rooms', '--campus', '01', '--weeks', '2-3', '--weekday', '3', '--periods', '1-2',
    '--seats', '80-100', '--building', 'b1', '--type', 't1', '--sort', '-seats']);
  assert.deepEqual(result.results.map(r => r.date), ['2026-09-09', '2026-09-16']);
  assert.equal(result.results[0].items[0].seats, 90);
  assert.deepEqual(calls.find(call => call.method === 'rooms.query')?.args, [{
    date: '2026-09-09', periods: [1, 2], campusId: '01', buildingIds: ['b1'], minSeats: 80, excludeSpecial: false, maxSeats: 100, roomType: 't1',
  }]);
  assert.equal((await json(app, ['rooms', '--campus', '01', '--periods', '3-1'], 2)).error.code, 2);
});

test('OA 和学院通知可读缓存、刷新、查看详情、维护订阅并轮询新命中', async () => {
  const { app, calls, state } = fakeSuperJLU();
  assert.equal((await json(app, ['oa', 'notices', '-k', '图书馆']))[0].id, 'oa-1');
  assert.equal(calls.some(call => call.method === 'notices.refresh'), false);
  assert.equal((await json(app, ['oa', 'notices', '--refresh']))[0].id, 'oa-1');
  const detail = await json(app, ['oa', 'detail', 'oa-1']);
  assert.equal(detail.attachments[0].name, '安排');
  assert.equal(detail.html, undefined);
  assert.equal((await json(app, ['oa', 'subscribe', 'list']))[0].id, 'sub-1');
  assert.equal((await json(app, ['oa', 'subscribe', 'remove', 'sub-1'])).removed, 'sub-1');
  assert.equal((await json(app, ['college']))[0].id, 'college:cs');
  assert.equal((await json(app, ['college', '计算机', '-n', '1', '--refresh']))[0].id, 'cs-1');
  app.notices.refresh = async () => {
    state.notices.push({ ...state.notices[0]!, id: 'new-match', title: '新通知' });
  };
  assert.deepEqual((await json(app, ['oa', 'watch', '--once'])).map(row => row.id), ['new-match']);
});

test('选项与节次解析可往返，错误输入有明确信息', () => {
  fc.assert(fc.property(fc.string().filter(s => !s.startsWith('-') && s !== '-h'), fc.integer({ min: 1, max: 14 }),
    (term, period) => {
      const parsed = parseArgs([`--term=${term}`, '--json', '--', '--help'], { json: 'flag', term: 'value' });
      assert.equal(parsed.options.term, term);
      assert.equal(parsed.options.json, true);
      assert.deepEqual(parsed.words, ['--help']);
      assert.deepEqual(range(`${period}-14`, '节次', 1, 14), [period, 14]);
    }));
  assert.throws(() => parseArgs(['--unknown'], { json: 'flag' }), /未知选项/u);
});

test('R3-8：按日 CLI 与 MCP 共同排除停课', async () => {
  const { app } = fakeSuperJLU();
  const [row] = app.schedule.day('2026-09-09');
  app.schedule.day = () => [{ ...row, adjusted: { kind: 'cancelled', detail: '停课' } }];
  assert.deepEqual((await json(app, ['today', '--date', '2026-09-09'])).items, []);
  const { toolsFor } = await import('../../src/mcp/tools.ts');
  const result = await toolsFor(app).get('courses_on_day').run({ date: '2026-09-09' });
  assert.deepEqual(result.items, []);
});

test('R3-12：无校历时 CLI 与 MCP 都能按周次查课', async () => {
  const { makeHost, makeSchool } = await import('../app/fake.ts');
  const { createSuperJLU } = await import('../../src/index.ts');
  const { toolsFor } = await import('../../src/mcp/tools.ts');
  const app = createSuperJLU(makeHost().host, { client: makeSchool().client });
  await app.sync.module('schedule');
  const result = await json(app, ['today', '--week', '1', '--weekday', '1']);
  assert.equal(result.date, null);
  assert.equal(result.items[0].name, '数学');
  const mcp = await toolsFor(app).get('courses_on_day').run({ week: 1, weekday: 1 });
  assert.deepEqual(mcp.items, result.items);
});

test('R3-15：CLI 与 MCP 默认显示待定考试', async () => {
  const { app, state } = fakeSuperJLU();
  state.exams = [{ name: '待定考试', id: 'x', date: null, start: null, end: null, place: '', status: 'unscheduled' }];
  assert.equal((await json(app, ['exams']))[0]?.name, '待定考试');
  const { toolsFor } = await import('../../src/mcp/tools.ts');
  const result = await toolsFor(app).get('exams').run({});
  assert.equal(result.items[0]?.name, '待定考试');
});

test('R3-24：培养方案按性质和类别筛选并保留课程明细', async () => {
  const { makeHost, makeSchool } = await import('../app/fake.ts');
  const { createSuperJLU } = await import('../../src/index.ts');
  const { toolsFor } = await import('../../src/mcp/tools.ts');
  const school = makeSchool();
  school.responses.cxscfa = [{ XH: '123', PYFADM: 'P', BYNJDM: '2026' }];
  school.responses.cxscfakzkc = [{ KCH: 'MA', KCM: '微积分', KCXZDM_DISPLAY: '必修', KCLBDM_DISPLAY: '通识基础',
    KCZXS: 48, KSLXDM_DISPLAY: '笔试', RDKCH: 'M0', XF: 3 }];
  school.responses.kzcx = [];
  const app = createSuperJLU(makeHost().host, { client: school.client });
  await app.sync.module('plan');
  const cliResult = await json(app, ['plan', '--nature', '必修']);
  assert.deepEqual(cliResult.items.map(c => [c.name, c.hours, c.examType, c.substituteFrom]), [['微积分', '48', '笔试', 'M0']]);
  const mcp = await toolsFor(app).get('plan_courses').run({ nature: '通识' });
  assert.deepEqual(mcp.items.map(c => c.name), ['微积分']);
});

test('R3-10：多周空教室支持逗号并返回各周共同空闲的教室', async () => {
  const { app } = fakeSuperJLU();
  app.rooms.query = async ({ date }) => ['A', date === '2026-08-31' ? 'B' : 'C']
    .map(id => ({ id, name: id, building: '一教', campusId: '01', seats: 90, type: '' }));
  const result = await json(app, ['rooms', '--campus', '01', '--weeks', '1,3', '--weekday', '1']);
  assert.deepEqual(result.items.map(r => r.id), ['A']);
  assert.deepEqual(result.results.map(x => x.items.length), [2, 2]);
  const { toolsFor, executeTool } = await import('../../src/mcp/tools.ts');
  const tool = toolsFor(app).get('free_rooms');
  const resultMcp = await executeTool(tool, { campus: '01', weeks: '1,3', weekday: 1 });
  assert.deepEqual(resultMcp.structuredContent.items.map(r => r.id), ['A']);
});

test('R3-18：CLI 与 MCP 独立刷新数字 OA 栏目及未关注学院，搜索可匹配正文', async () => {
  const { makeHost, makeSchool } = await import('../app/fake.ts');
  const { response } = await import('../network/fake.ts');
  const { createSuperJLU } = await import('../../src/index.ts');
  const { toolsFor, executeTool } = await import('../../src/mcp/tools.ts');
  const { host } = makeHost();
  const school = makeSchool();
  const requests: URL[] = [];
  school.client.request = async (_, url) => {
    const request = new URL(url);
    requests.push(request);
    const id = request.searchParams.has('searchId') ? '42' : '41';
    return response(`<a class="font14" href="getInformation.action?id=${id}&channelId=179577">安排</a>`, url);
  };
  host.http.request = async req => ({ status: 200, url: req.url, headers: [], body: Buffer.from(
    '<li><a href="/info/1001/1234.htm">软件学院通知</a></li>').toString('base64') });
  const app = createSuperJLU(host, { client: school.client });
  await app.settings.set('noticeChannels', []);
  assert.equal((await json(app, ['oa', 'notices', '--category', '179577', '--refresh']))[0].id, '41');
  const tools = toolsFor(app);
  const result = await executeTool(tools.get('oa_notices'), { category: '179577', keyword: '正文词', refresh: true });
  assert.equal(result.structuredContent.items[0]?.id, '42');
  assert.ok(requests.some(url => url.searchParams.get('searchId') === '正文词'));
  assert.equal((await json(app, ['college', 'csw-xytz', '--refresh']))[0]?.title, '软件学院通知');
  assert.deepEqual(app.state.get().prefs.noticeChannels, []);
});

test('R3-19、R3-20：订阅首轮建立基线，新命中通知并按命中时间查询', async () => {
  const { makeHost, makeSchool } = await import('../app/fake.ts');
  const { response } = await import('../network/fake.ts');
  const { createSuperJLU } = await import('../../src/index.ts');
  const { toolsFor, executeTool } = await import('../../src/mcp/tools.ts');
  const { host } = makeHost();
  const school = makeSchool();
  let version = 1, department = '教务处';
  const shown: string[] = [];
  host.notify.show = async n => { shown.push(n.body); };
  school.client.request = async (_, url) => response(
    `<div><a class=font14 href="getInformation.action?id=${version}">图书馆讲座 ${version}</a><a>${department}</a></div>`, url);
  const opts = { client: school.client, now: () => new Date('2026-09-09T04:00:00Z') };
  const app = createSuperJLU(host, opts);
  const rule = await json(app, ['oa', 'subscribe', 'add', '-k', '讲座,奖学金', '--dept', '教务处']);
  assert.deepEqual(rule.keywords, ['讲座', '奖学金']);
  assert.deepEqual(rule.depts, ['教务处']);
  assert.deepEqual(await json(app, ['oa', 'watch', '--once']), []);
  version = 2;
  const hits = await json(createSuperJLU(host, opts), ['oa', 'watch', '--once']);
  assert.equal(hits[0]?.id, '2');
  assert.equal(shown.length, 1);
  const restored = createSuperJLU(host, opts);
  await restored.init();
  const result = await executeTool(toolsFor(restored).get('oa_new_matches'), { since: '2026-09-09T11:59:59' });
  assert.equal(result.structuredContent.items[0]?.matchedAt, '2026-09-09T12:00:00');
  assert.deepEqual(await json(restored, ['oa', 'watch', '--once']), []);
  version++;
  department = '其他单位';
  assert.deepEqual(await json(restored, ['oa', 'watch', '--once']), []);
  assert.equal(shown.length, 1);
});

test('R3-23：按站点列出、检查和清理会话，MCP 只读展示', async () => {
  const { makeHost } = await import('../app/fake.ts');
  const { createSuperJLU } = await import('../../src/index.ts');
  const { CookieJar } = await import('../../src/net/cookies.ts');
  const { toolsFor } = await import('../../src/mcp/tools.ts');
  const { host, values } = makeHost();
  const part = (url, name) => {
    const jar = new CookieJar();
    jar.set(name + '=fixture; Path=/', url);
    return { ...jar.serialize(), username: 'student', state: 'ok' };
  };
  values.set('session', { version: 3, owner: 'student', route: 'direct',
    direct: part('https://iedu.jlu.edu.cn/', 'JSESSIONID'),
    cas: part('https://cas.jlu.edu.cn/', 'CASTGC'),
    vpn: part('https://vpn.jlu.edu.cn/', 'VPN') });
  host.http.request = async req => {
    assert.equal(new URL(req.url).origin, 'https://vpn.jlu.edu.cn');
    assert.ok(req.headers.some(([key, value]) => key.toLowerCase() === 'cookie' && value === 'VPN=fixture'));
    return { status: 200, url: req.url, headers: [], body: Buffer.from('<html>门户</html>').toString('base64') };
  };
  const app = createSuperJLU(host);
  const listed = await json(app, ['sessions', 'list']);
  assert.ok(listed.sites.some(site => site.id === 'pay'));
  assert.ok(listed.sites.some(site => site.id === 'cas' && site.state === 'ok'));
  assert.equal((await json(app, ['sessions', 'check', 'vpn'])).site.state, 'ok');
  assert.equal((await json(app, ['sessions', 'clear', 'vpn'])).cleared, true);
  const tools = toolsFor(app);
  const mcp = await tools.get('sessions_status').run({});
  assert.equal(mcp.sites.find(site => site.id === 'vpn').state, 'none');
  assert.equal(mcp.sites.find(site => site.id === 'jwxt').state, 'ok');
  assert.equal((await tools.get('session_status').run({})).sites, undefined);
});

test('R3-21：历史学期显式拉取，CSV 读写和 MCP 覆盖共用核心', async () => {
  const { makeHost, makeSchool } = await import('../app/fake.ts');
  const { createSuperJLU } = await import('../../src/index.ts');
  const { host, values } = makeHost();
  const school = makeSchool();
  const mk = text => Buffer.from(text).toString('base64');
  const csv = {
    schedule: mk('课程,教师,地点,星期,开始节,结束节,周次\n文件课,陈,一教,1,1,2,1'),
    grades: mk('课程,学分,成绩,学期,教务绩点,课程性质\n文件成绩,2,90,2025-2026-2,3.8,必修'),
    exams: mk('课程,开始,结束,地点,座位号,考试名称,学期\n文件考试,,,一教,22,期末,2025-2026-2'),
  };
  values.set('session', { version: 3, owner: 'student', route: 'direct',
    direct: { username: 'student', state: 'ok', cookies: [] } });
  const app = createSuperJLU(host, { client: school.client, mcpCsv: csv });
  await app.sync.module('schedule');
  assert.equal(app.state.get().calendar.termId, '2026-2027-1');
  const output = new Map();
  const run = async args => {
    let text = '', error = '';
    const code = await app.cli.run(args, { out: msg => { text += msg; }, err: msg => { error += msg; },
      readFile: async path => csv[path.replace('.csv', '')], writeFile: async (path, data) => output.set(path, data) });
    assert.equal(code, 0, error || text);
    return text;
  };
  await run(['fetch', '--term', '2025-2026-2', '--what', 'schedule', '--schedule-out', 'history.csv']);
  assert.equal(school.forms['/jwapp/sys/wdkb/modules/xskcb/cxxszhxqkb.do'].XNXQDM, '2025-2026-2');
  assert.equal(app.state.get().calendar.termId, '2026-2027-1');
  assert.match(output.get('history.csv'), /数学/);
  assert.match(await run(['ics', 'schedule.csv', '--first-monday', '2026-09-07']), /SUMMARY:文件课/);
  assert.match(await run(['today', 'schedule.csv', '--week', '1', '--weekday', '1']), /文件课/);
  const lines = Buffer.from(csv.schedule, 'base64').toString('utf8').split('\n');
  const standardInput = await cli(app, ['today', '-', '--week', '1', '--weekday', '1'], async () => {
    if (!lines.length) throw new Error('EOF');
    return lines.shift();
  });
  assert.equal(standardInput.code, 0);
  assert.match(standardInput.stdout, /文件课/);
  assert.match(await run(['gpa', 'grades.csv', '--json']), /"credits":2/);
  assert.match(await run(['exams', 'exams.csv']), /文件考试/);
  const send = (method, params) => app.mcp.handle({ jsonrpc: '2.0', id: 1, method, params });
  await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
  await app.mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const result = await send('tools/call', { name: 'list_grades', arguments: {} });
  assert.equal(result.result.structuredContent.items[0]?.name, '文件成绩');
});

test('R3-22：各诊断命令输出脱敏报告，演示能够离线运行', async () => {
  const { makeHost, makeSchool } = await import('../app/fake.ts');
  const { createSuperJLU } = await import('../../src/index.ts');
  const { response } = await import('../network/fake.ts');
  const school = makeSchool();
  school.responses.xscjcx[0].KCM = '个人信息示例';
  school.responses.cxxsscfa = [{ XH: '秘密学号', PYFADM: 'P', CZSJ: 'T1' }];
  school.responses.cxscfakzkc = [{ KCH: 'SECRET', KCM: '个人信息示例', XF: 3 }];
  school.responses.kzcx = [];
  const emap = school.client.emap;
  school.client.emap = async (module, path, form) => path === 'modules/kxjscx.do'
    ? { search: [{ name: 'SFKT', caption: '空调' }], fields: ['SFKT'] }
    : emap(module, path, form);
  school.client.request = async (_, url) => response(
    '<a href="PortalInformation!jldxList.action?channelId=1234">公告</a><a class=font14 href="getInformation.action?id=9">个人信息示例</a>', url);
  const app = createSuperJLU(makeHost().host, { client: school.client });
  for (const args of [['explore'], ['gpa', '--probe'], ['plan', '--probe'], ['rooms', '--probe'], ['oa', 'notices', '--probe']]) {
    const result = await json(app, args);
    assert.ok(result.checks.length);
    assert.doesNotMatch(JSON.stringify(result), /秘密学号|个人信息示例|SECRET|Cookie|Authorization/);
  }
  assert.deepEqual(await json(app, ['rooms', '--list-fields']), [{ name: 'SFKT', label: '空调' }]);
  assert.equal(app.state.get().sync.grades.status, 'idle');
  assert.doesNotMatch(school.calls.join('\n'), /\/bysc\.do/);
  const before = school.calls.length;
  assert.match((await cli(app, ['--demo', 'today', '--week', '1', '--weekday', '1'])).stdout, /第/);
  assert.equal(school.calls.length, before);
  assert.equal(app.state.get().demo, false);
});

test('R4-13：CLI 原始 CSV 保留换行和引号转义并去除控制字符', async () => {
  const { createSuperJLU } = await import('../../src/index.ts');
  const { makeHost, makeSchool } = await import('../app/fake.ts');
  const { host, values } = makeHost(), school = makeSchool();
  school.responses.cxxszhxqkb[0].KCM = '数学\u001b[2J\u009b"课';
  values.set('session', { version: 3, owner: 'student', route: 'direct',
    direct: { username: 'student', state: 'ok', cookies: [] } });
  const app = createSuperJLU(host, { client: school.client });
  const result = await cli(app, ['sync', '--what', 'schedule', '--schedule-out', '-']);
  assert.equal(result.code, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /[\u001b\u009b]/);
  assert.match(result.stdout, /"数学\[2J""课"/);
  assert.equal(result.stdout.trimEnd().split('\r\n').length, 2);
});

test('R4-14：CLI 和 MCP 的培养方案忽略仅出现在课表上的课程', async () => {
  const { createSuperJLU } = await import('../../src/index.ts');
  const { makeHost, makeSchool } = await import('../app/fake.ts');
  const { request } = await import('../mcp/protocol-fixture.ts');
  const school = makeSchool();
  school.responses.cxxsscfa = [{ XH: 'student', PYFADM: 'P', CZSJ: 'T1' }];
  school.responses.cxscfakzkc = [{ KCH: 'plan', KCM: '方案课', XF: 3 }];
  school.responses.kzcx = [];
  const app = createSuperJLU(makeHost().host, { client: school.client });
  await app.sync.module('schedule');
  assert.equal((await app.sync.module('plan')).status, 'ok');
  assert.deepEqual(app.state.get().completion?.groups.flatMap(group => group.courses.map(course => course.name)).sort(), ['数学', '方案课']);
  assert.deepEqual((await json(app, ['plan'])).items.map(row => row.name), ['方案课']);
  const reply = await app.mcp.handle(request('tools/call', { name: 'plan_courses', arguments: {} }));
  assert.deepEqual(reply.result.structuredContent.items.map(row => row.name), ['方案课']);
});
