import { flatMap, fromEntries } from '../compat.ts';
import { releaseVersion } from '../version.ts';
import { SessionExpiredError } from '../internal.ts';
import type { CsvKind, DiagnosticKind, ModuleId, ModuleStatus, NoticeItem, RoomSort, SuperJLU } from '../api.ts';
import { CliError, int, oneOf, parseArgs, value } from './args.ts';
import type { Definitions, Options } from './args.ts';
import { login, loginOptions, needsLogin } from './account.ts';
import type { CliIo } from './account.ts';
import { sessionSiteIds } from '../auth/sites.ts';
import { queryNotices, resolveNoticeChannel, splitSubscriptionTerms } from '../notices/channels.ts';
import { encodeBase64 } from '../network/public-http.ts';
import { attendance } from '../timetable/attendance.ts';
import { searchRooms } from '../rooms/search.ts';
import { selectPlanCourses } from '../jwxt/plan.ts';
import { examRows } from '../jwxt/exams-view.ts';
import { currentDate, dateMs, gpa, range, showList, terminalText } from './views.ts';

type Output = { data: unknown; display: string; code?: number; raw?: boolean };
type Context = { app: SuperJLU; options: Options; words: string[]; io: CliIo; emit(output: Output): void };
type Command = {
  synopsis: string;
  help: string;
  options?: Definitions;
  short?: Record<string, string>;
  words?: number;
  run(context: Context): Output | void | Promise<Output | void>;
};

const moduleIds = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'] as const;
const sessionLabels = { none: '未登录', ok: '有效', expired: '已过期', checking: '检查中' };
const routeLabels = { direct: '校园网直连', webvpn: 'WebVPN' };
const noticeLine = (item: NoticeItem) => `[${item.id}] ${item.publishedAt ?? '日期未知'}  ${item.title}  ${item.dept}`;
const statusLine = (name: string, value: ModuleStatus) => {
  const label = { idle: '未同步', running: '同步中', ok: '完成', error: '失败', stale: '结果已过期' }[value.status];
  return `${name}  ${label}${value.error ? '  ' + value.error.message : ''}`;
};
const out = (data: unknown, display: string, code?: number): Output => ({ data, display, code });
const flag = 'flag' as const;
const arg = 'value' as const;
const noticesOptions = { category: arg, keyword: arg, limit: arg, refresh: flag, more: flag, pages: arg };
const loginHint = '会话需要登录，请运行 superjlu login。';

function localStatus(app: SuperJLU, code?: number) {
  const { session, legacyLoginNeedsConfirmation } = app.state.get();
  const data = { ...session, needs_login: needsLogin(session.jwxt),
    ...(legacyLoginNeedsConfirmation && { message: '已导入旧版离线资料，请重新登录以确认账号。' }) };
  return out(data, `教务  ${sessionLabels[session.jwxt]}\nWebVPN  ${sessionLabels[session.vpn]}${data.message ? '\n' + data.message : ''}`, code);
}

async function checkedStatus(app: SuperJLU) {
  const jwxt = await app.auth.check();
  const data = { ...app.state.get().session, jwxt, needs_login: needsLogin(jwxt) };
  return out(data, `教务  ${sessionLabels[jwxt]}`, data.needs_login ? 3 : 0);
}

async function inputView({ app, words, io }: Context, kind: CsvKind, firstMonday?: string) {
  const path = words[0];
  if (!path && !firstMonday) return app;
  if (!app.data) throw new CliError('当前核心没有提供 CSV 入口。');
  if (!path) return app.data.csvView({}, firstMonday);
  let data: string;
  if (path === '-' && !io.readFile && io.prompt) {
    const lines: string[] = [];
    for (;;) {
      const line = await io.prompt('').catch(() => null);
      if (line === null) break;
      lines.push(line);
    }
    data = encodeBase64(new TextEncoder().encode(lines.join('\n')));
  } else {
    if (!io.readFile) throw new CliError('当前终端可用 “-” 从标准输入读取 CSV。');
    data = await io.readFile(path);
  }
  return app.data.csvView({ [kind]: data }, firstMonday);
}

async function writeCliFile(io: CliIo, path: string, text: string) {
  if (!io.writeFile) throw new CliError('当前终端可指定 “-” 并重定向标准输出到文件。');
  await io.writeFile(path, text);
}

async function diagnostic({ app, options, io }: Context, kind: DiagnosticKind) {
  if (!app.diagnostics) throw new CliError('当前核心未提供诊断入口。');
  const term = value(options, 'term') || undefined;
  if (term && !/^\d{4}-\d{4}-[123]$/.test(term)) throw new CliError('学期格式应为 YYYY-YYYY-N，如 2025-2026-2。');
  const category = value(options, 'category');
  const result = await app.diagnostics.probe(kind, { term, ...(category && { channel: resolveNoticeChannel(app, category) }) });
  const text = JSON.stringify(result, null, 2) + '\n';
  const path = value(options, 'out', '-');
  if (path === '-') return { data: result, display: text, raw: true };
  await writeCliFile(io, path, text);
  return out(result, '已写入 ' + path);
}

async function sync({ app, options, io }: Context) {
  const target = oneOf(value(options, 'what', 'all'), ['all', ...moduleIds], '同步模块');
  const state = app.state.get();
  const explicitlyLogin = options['force-login'] || options.user || options.vpn;
  if (!state.demo && (explicitlyLogin || needsLogin(state.session.jwxt))) {
    if (!explicitlyLogin && (options.json || !io.prompt)) throw new CliError(loginHint, 3);
    await login(app, options, io);
  }
  const term = value(options, 'term') || undefined;
  if (term && !/^\d{4}-\d{4}-[123]$/.test(term)) throw new CliError('学期格式应为 YYYY-YYYY-N，如 2025-2026-2。');
  const result: Partial<Record<ModuleId, ModuleStatus>> = target === 'all'
    ? await app.sync.all(term || options.force ? { ...(term && { term }), ...(options.force && { force: true }) } : undefined)
    : { [target]: term ? await app.sync.module(target, { term }) : await app.sync.module(target) };
  const items = Object.entries(result);
  const code = items.some(([, s]) => s.error?.code === 'session-expired') ? 3
    : items.some(([, s]) => s.status !== 'ok') ? 2 : 0;
  const outputs = flatMap((['schedule', 'grades', 'exams'] as const), kind => {
    const path = value(options, kind + '-out');
    return path ? [{ kind, path }] : [];
  });
  if (outputs.some(file => file.path === '-') && outputs.length !== 1) throw new CliError('每次只可把一份 CSV 写到标准输出。');
  for (const { kind, path } of outputs) {
    if (!app.data) throw new CliError('当前核心没有提供 CSV 导出入口。');
    if (result[kind]?.status !== 'ok') continue;
    const csv = await app.data.exportCsv(kind, term);
    if (path === '-') return { data: { kind, csv, sync: result }, display: csv, code, raw: true };
    await writeCliFile(io, path, csv);
  }
  return out(result, showList(items, ([key, item]) => statusLine(key, item)), code);
}

async function rooms(context: Context) {
  const { app, options } = context;
  if (options.probe) return diagnostic(context, 'rooms');
  const lists = ['list-campuses', 'list-buildings', 'list-types', 'list-fields'].filter(name => options[name]);
  const campusId = value(options, 'campus');
  if (lists.length > 1) throw new CliError('每次只选择一种教室代码列表。');
  if (lists.length) {
    if (options['list-buildings'] && !campusId) throw new CliError('--list-buildings 需要 --campus。');
    const { campuses, buildings, types, fields } = await app.rooms.meta();
    if (options['list-fields']) return out(fields ?? [], showList(fields ?? [], field => `${field.name}  ${field.label}`));
    const rows = options['list-campuses'] ? campuses : options['list-types'] ? types : buildings.filter(b => b.campusId === campusId);
    return out(rows, showList(rows, item => `${item.id}  ${item.name}`));
  }
  if (!campusId) throw new CliError('请用 --campus 指定校区，或用 --list-campuses 查看代码。');
  const [first, last] = range(value(options, 'periods', '1-2'), '节次', 1, 14);
  const periods: [number, number] = [first!, last!];
  const [minSeats, maxSeats] = options.seats ? range(value(options, 'seats'), '座位数', 0, undefined, true) : [];
  const buildingIds = value(options, 'building').split(',').map(x => x.trim()).filter(Boolean);
  const byWeek = options.weeks !== undefined || options.weekday !== undefined;
  if (byWeek && (options.date || !options.weeks || !options.weekday)) throw new CliError('--date 与 --weeks 加 --weekday 任选一种。');
  const date = byWeek ? undefined : value(options, 'date', currentDate());
  if (date) dateMs(date);
  const roomType = value(options, 'type');
  const order = value(options, 'sort', 'name');
  oneOf(order.replace(/^-/, ''), ['name', 'building', 'seats', 'exam_seats'], '排序字段');
  const [minExamSeats, maxExamSeats] = options['exam-seats'] ? range(value(options, 'exam-seats'), '考试座位数', 0, undefined, true) : [];
  const fields = options.field as string[] | undefined;
  const extra = fields && fromEntries(fields.map(input => {
    const match = /^([A-Z][A-Z0-9_]*)=(.+)$/.exec(input);
    if (!match) throw new CliError('--field 格式应为 字段=值。');
    return [match[1]!, match[2]!];
  }));
  const query = { date, periods, campusId, buildingIds: buildingIds.length ? buildingIds : undefined, minSeats,
    excludeSpecial: Boolean(options['exclude-special']), sort: order as RoomSort,
    ...(byWeek && { weeks: value(options, 'weeks'), weekday: int(value(options, 'weekday'), '星期', 1, 7) }),
    ...(maxSeats !== undefined && { maxSeats }), ...(roomType && { roomType }),
    ...(minExamSeats !== undefined && { minExamSeats }), ...(maxExamSeats !== undefined && { maxExamSeats }), ...(extra && { extra }) };
  const result = await (app.rooms.search?.(query) ?? searchRooms(app.rooms, app.state.get().calendar?.termStart ?? null, query));
  return out(result, showList(result.items, room => `${room.building}  ${room.name}  ${room.seats ?? '未知'} 座  ${room.type}`, '没有符合条件的空教室。'));
}

async function oa(context: Context) {
  const { app, options, words, emit } = context;
  if (options.probe) return diagnostic(context, 'oa');
  const action = oneOf(words[0] ?? 'notices', ['notices', 'detail', 'subscribe', 'watch'], 'OA 操作');
  const category = value(options, 'category');
  const source = resolveNoticeChannel(app, category);
  if (action === 'subscribe') {
    const verb = oneOf(words[1] ?? 'list', ['list', 'add', 'remove'], '订阅操作');
    if (verb !== 'remove' && words.length > 2) throw new CliError('订阅操作参数过多。');
    if (verb === 'add') {
      const keyword = value(options, 'keywords', value(options, 'keyword')).trim();
      if (!keyword) throw new CliError('请用 -k 指定订阅关键词。');
      const keywords = splitSubscriptionTerms(keyword);
      const depts = splitSubscriptionTerms(value(options, 'dept'));
      if (!keywords.length) throw new CliError('请用 -k 指定订阅关键词。');
      const added = await app.notices.subscribe(keywords[0]!, [source.startsWith('oa:') ? 'oa' : source] as NoticeItem['source'][],
        { keywords, depts, channel: source });
      return out(added, `已添加订阅 ${added.id}  ${added.keyword}`);
    }
    if (verb === 'remove') {
      const id = words[2];
      if (!id) throw new CliError('请提供要移除的订阅 ID。');
      if (!app.state.get().subscriptions.some(item => item.id === id)) throw new CliError('没有这个订阅 ID。');
      await app.notices.unsubscribe(id);
      return out({ removed: id }, `已移除订阅 ${id}`);
    }
    const rows = app.state.get().subscriptions;
    return out(rows, showList(rows, item => `${item.id}  ${item.keyword}  ${item.sources === 'all' ? '全部栏目' : item.sources.join('、')}`));
  }
  if (action === 'detail') {
    if (!words[1] || words.length !== 2) throw new CliError('用法为 superjlu oa detail <通知 ID>。');
    const { html: _html, ...detail } = await app.notices.detail(words[1]);
    return out(detail, [noticeLine(detail), detail.text,
      ...detail.attachments.map(a => `${a.name}  ${a.url}`)].filter(Boolean).join('\n'));
  }
  if (words.length > 1) throw new CliError('OA 操作参数过多。');
  if (action === 'notices') {
    const keyword = value(options, 'keyword');
    const limit = int(value(options, 'limit', '30'), '条数', 1);
    const pages = options.pages ? int(value(options, 'pages'), '页数', 1) : undefined;
    const items = (await queryNotices(app, { channel: source, keyword, pages, more: Boolean(options.more),
      refresh: Boolean(options.refresh || category || keyword && app.notices.list) })).slice(0, limit);
    return out(items, showList(items, noticeLine, '暂无通知。'));
  }

  const interval = int(value(options, 'interval', '30'), '检查间隔（分钟）', 1, Math.floor(2_147_483_647 / 60_000));
  const watch = app.notices.watch ?? (() => {
    const known = new Set(app.notices.search('').map(item => item.id));
    return async () => {
      await app.notices.refresh();
      const rows = app.notices.search('');
      const matches = rows.filter(item => !known.has(item.id) && item.matched.length);
      for (const item of rows) known.add(item.id);
      return matches;
    };
  })();
  do {
    const matches = await watch(category ? source : undefined);
    emit(out(matches, showList(matches, noticeLine, '没有新的订阅命中。')));
    if (!options.once) await new Promise<void>(resolve => setTimeout(resolve, interval * 60_000));
  } while (!options.once);
}

const commandDefinitions: Record<string, Command> = {
  login: {
    synopsis: '[--user 邮箱前缀] [--vpn] [--save-credentials] [--no-auto-captcha]', help: '交互登录教务或 WebVPN。',
    options: loginOptions,
    async run({ app, options, io }) {
      const result = await login(app, options, io);
      return out(result, `登录成功  ${result.username}  ${routeLabels[result.route]}`);
    },
  },
  sessions: {
    synopsis: '[list | check [站点] | keepalive | clear [站点]]', help: '查看、检查或续期会话。clear 退出账号并清除关联会话，已同步的资料会保留。',
    words: 2, options: { 'forget-password': flag },
    async run({ app, options, words }) {
      const [raw = 'list', site] = words;
      const action = oneOf(raw, ['list', 'check', 'keepalive', 'clear'], '会话操作');
      if (site && (action === 'list' || action === 'keepalive')) throw new CliError('此操作不接受站点参数。');
      if (action === 'list') {
        const local = localStatus(app);
        const sites = app.sessions?.list();
        if (!sites) return local;
        return out({ ...local.data as object, sites }, showList(sites, row =>
          `${row.id}  ${row.name}  ${row.state === 'unknown' ? '待确认' : sessionLabels[row.state]}`));
      }
      if (site && app.sessions && !options['forget-password']) {
        const id = oneOf(site, sessionSiteIds, '站点');
        if (action === 'clear') {
          await app.sessions.clear(id);
          return out({ cleared: true, site: id }, `已清除 ${id} 会话。`);
        }
        if (id !== 'jwxt') {
          const result = await app.sessions.check(id);
          return out({ site: result }, `${result.name}  ${result.state === 'unknown' ? '待确认' : sessionLabels[result.state]}`,
            result.state === 'unknown' ? 1 : result.state === 'expired' || result.state === 'none' ? 3 : 0);
        }
      } else if (site && site !== 'jwxt') throw new CliError('该操作需要可用的站点会话。');
      if (action === 'check' || action === 'keepalive') return checkedStatus(app);
      await app.auth.logout(options['forget-password'] ? { forgetPassword: true } : undefined);
      return out({ cleared: true }, '已退出教务，关联会话已清除，已同步的资料会保留。');
    },
  },
  campus: {
    synopsis: '[--probe | 服务 ID]', help: '列出校园服务、获取跳转链接或检查网络。',
    words: 1, options: { probe: flag },
    async run({ app, options, words }) {
      if (options.probe && words.length) throw new CliError('--probe 与服务 ID 任选一个。');
      if (options.probe) {
        const result = await app.network.check();
        return out(result, showList(result.items, item => `${item.name}  ${item.ok ? '可用' : '不可用'}  ${item.detail}`),
          result.items.every(item => item.ok) ? 0 : 1);
      }
      const id = words[0];
      if (id) {
        if (!app.campus.links().some(link => link.id === id)) throw new CliError('没有这个校园服务 ID。');
        const result = await app.campus.jump(id);
        return out(result, result.url);
      }
      const rows = app.campus.links();
      return out(rows, showList(rows, item => `${item.id}  ${item.name}  ${item.url}`));
    },
  },
  status: {
    synopsis: '[--check]', help: '查看本地教务会话，或联网确认是否有效。',
    options: { check: flag },
    run({ app, options }) {
      return options.check ? checkedStatus(app) : localStatus(app, needsLogin(app.state.get().session.jwxt) ? 3 : 0);
    },
  },
  ics: {
    synopsis: '[课表.csv | -] [--first-monday 日期] [--reminder-minutes 分钟] [-o 路径]', help: '导出 iCalendar 课表。',
    words: 1, options: { 'reminder-minutes': arg, 'first-monday': arg, out: arg }, short: { '-o': 'out' },
    async run(context) {
      const { options, io } = context;
      const app = await inputView(context, 'schedule', value(options, 'first-monday') || undefined);
      if (!app.state.get().calendar?.termStart) throw new CliError('缺少开学周一，请先同步校历或传入 --first-monday。');
      const remind = options['reminder-minutes'];
      const skipped = new Set<string>();
      const ics = app.schedule.exportIcs({ reminderMinutes: remind !== undefined ? int(value(options, 'reminder-minutes'), '提醒分钟数', 0) : undefined,
        onSkipped: item => skipped.add(item.name) });
      if (skipped.size) io.err(terminalText('缺节次时间，已跳过：' + [...skipped].join('、')) + '\n');
      const path = value(options, 'out', '-');
      if (path === '-') return { data: { ics }, display: ics, raw: true };
      await writeCliFile(io, path, ics);
      return out({ path }, '已写入 ' + path);
    },
  },
  gpa: {
    synopsis: '[成绩.csv | -] [--scheme 方案] [--rule 规则] [--term 学期] [--official | --list-schemes | --list-rules]', words: 1,
    help: '计算加权绩点，或查看教务官方绩点与可用规则。',
    options: { scheme: arg, rule: arg, term: arg, official: flag, 'list-schemes': flag, 'list-rules': flag,
      probe: flag, out: arg, debug: flag }, short: { '-o': 'out' },
    async run(context) {
      const { options } = context;
      if (options.probe) return diagnostic(context, 'gpa');
      const app = await inputView(context, 'grades');
      if (['official', 'list-schemes', 'list-rules'].filter(key => options[key]).length > 1) throw new CliError('每次只选择一种绩点查询。');
      if (options.official) {
        const official = app.state.get().officialGpa;
        if (!official) throw new CliError('暂无官方绩点，请先运行 superjlu sync --what officialGpa。');
        return out(official, showList(official.items, item => `${item.label}  ${item.value}`));
      }
      if (options['list-schemes']) {
        const items = app.state.get().schemes.map(({ id, name, base, builtin }) => ({ id, name, base, builtin }));
        return out(items, showList(items, item => `${item.id}  ${item.name}`));
      }
      if (options['list-rules']) {
        const items = app.grades.rules();
        return out(items, showList(items, item => `${item.id}  ${item.label}  ${item.summary}`));
      }
      const result = gpa(app, options);
      return out(result, [`绩点 ${result.gpa ?? '暂无'}  加权均分 ${result.weightedScore ?? '暂无'}  ${result.courses} 门  ${result.credits} 学分`,
        `规则 ${result.rule}`, ...result.warnings].join('\n'));
    },
  },
  today: {
    synopsis: '[课表.csv | -] [--date 日期 | --week 周次 --weekday 星期]', help: '查看北京时间今天或指定日期的课表。',
    words: 1, options: { date: arg, week: arg, weekday: arg },
    async run(context) {
      const { options } = context;
      const app = await inputView(context, 'schedule');
      const byWeek = options.week !== undefined || options.weekday !== undefined;
      if (byWeek && (options.date || !options.week || !options.weekday)) throw new CliError('--date 与 --week 加 --weekday 任选一种。');
      const week = byWeek ? int(value(options, 'week'), '教学周', 1, 53) : null;
      const day = value(options, 'date', currentDate());
      if (week === null) dateMs(day);
      const { date, items } = attendance(app, week === null ? { date: day } :
        { week, weekday: int(value(options, 'weekday'), '星期', 1, 7) });
      return out({ date, items }, `${date ?? '第 ' + week + ' 周'}\n${showList(items, item => `第 ${item.periods.join('-')} 节  ${item.name}  ${item.place}`, '当天无课。')}`);
    },
  },
  explore: {
    synopsis: '[--term 学期] [-o 报告路径]', help: '生成教务接口、空教室和 OA 的脱敏诊断报告。',
    options: { term: arg, out: arg, debug: flag }, short: { '-o': 'out' },
    run: context => diagnostic(context, 'explore'),
  },
  sync: {
    synopsis: '[--what 模块] [--term 学期] [--schedule-out 路径] [--grades-out 路径] [--exams-out 路径] [--force] [--force-login] [--user 邮箱前缀] [--vpn] [--save-credentials]', help: '同步教务与通知。fetch 可作为别名。',
    options: { ...loginOptions, what: arg, force: flag, 'force-login': flag, term: arg,
      'schedule-out': arg, 'grades-out': arg, 'exams-out': arg, probe: flag, debug: flag },
    run: context => context.options.probe ? diagnostic(context, 'explore') : sync(context),
  },
  exams: {
    synopsis: '[考试.csv | -] [--all]', help: '查看考试及倒计时。', words: 1, options: { all: flag },
    async run(context) {
      const { options } = context;
      const app = await inputView(context, 'exams');
      const state = app.state.get();
      if (state.exams.length === 0 && state.sync.exams.status !== 'ok') throw new CliError('本地暂无考试数据，请先同步。');
      const items = examRows(state.exams, Boolean(options.all));
      return out(items, showList(items, item => [item.countdown, item.name, item.start, item.place, item.seat].filter(Boolean).join('  '), '暂无符合条件的考试。'));
    },
  },
  rooms: {
    synopsis: '[--list-campuses | --list-buildings | --list-types | --list-fields] [--campus 代码] [--date 日期 | --weeks 周范围 --weekday 星期] [--periods 节次] [--building 楼栋] [--type 类型] [--seats 范围] [--exam-seats 范围] [--field 字段=值] [--sort 字段]',
    help: '查询空教室，或查看校区、楼栋和类型代码。',
    options: { 'list-campuses': flag, 'list-buildings': flag, 'list-types': flag, 'list-fields': flag, campus: arg, date: arg, periods: arg,
      building: arg, type: arg, seats: arg, 'exam-seats': arg, field: 'list', weeks: arg, weekday: arg, sort: arg, 'exclude-special': flag, probe: flag, debug: flag, out: arg }, short: { '-o': 'out' }, run: rooms,
  },
  plan: {
    synopsis: '[--refresh] [--status 状态] [--term 学期] [--group 课组] [--nature 性质或类别]', help: '查看培养方案与课程修读情况。',
    options: { refresh: flag, status: arg, term: arg, group: arg, nature: arg, probe: flag, 'debug-known': flag, debug: flag, out: arg },
    short: { '-o': 'out' },
    async run(context) {
      const { app, options } = context;
      if (options.probe || options['debug-known']) return diagnostic(context, 'plan');
      if (options.refresh) {
        const status = await app.sync.module('plan');
        if (status.status !== 'ok') {
          throw new CliError(status.error?.message ?? '培养方案同步失败。', status.error?.code === 'session-expired' ? 3 : 1);
        }
      }
      const data = app.state.get().completion;
      if (!data) throw new CliError('本地暂无培养方案，请先同步。');
      const query = { status: value(options, 'status'), term: value(options, 'term'), group: value(options, 'group'), nature: value(options, 'nature') };
      const items = app.plan?.courses(query) ?? selectPlanCourses(data.groups, query);
      return out({ plan: data.plan, required: data.totalRequired, earned: data.totalEarned, items },
        `${data.plan}  已获 ${data.totalEarned}/${data.totalRequired} 学分\n${showList(items,
          c => `${c.group}  ${c.name}  ${c.credit} 学分  ${c.status}`, '没有符合条件的课程。')}`);
    },
  },
  oa: {
    synopsis: '[notices | detail ID | subscribe [add|list|remove] [ID] | watch [--once]] [--category 栏目] [-k 关键词] [--limit 条数] [--refresh | --more] [--interval 分钟] [--dept 单位]',
    help: '查看 OA 通知、维护订阅和定期检查新通知。',
    words: 3, options: { ...noticesOptions, keywords: arg, dept: arg, interval: arg, once: flag, probe: flag, debug: flag, out: arg },
    short: { '-k': 'keyword', '-n': 'limit', '-o': 'out' }, run: oa,
  },
  adjustments: {
    synopsis: '', help: '查看本学期调课、停课及补课记录。',
    run({ app }) {
      const state = app.state.get();
      const items = state.adjustments;
      const synced = state.sync.adjustments.status === 'ok';
      return out({ autoApply: state.prefs.applyAdjustments, synced, items }, showList(items,
        item => `${item.course}  ${item.detail}`, synced ? '暂无调课记录。' : '尚未同步调课记录。'));
    },
  },
  college: {
    synopsis: '[栏目] [-k 关键词] [--limit 条数] [--refresh]', help: '列出学院栏目，或查看学院通知。',
    words: 1, options: { keyword: arg, limit: arg, refresh: flag }, short: { '-k': 'keyword', '-n': 'limit' },
    async run({ app, options, words }) {
      if (!words[0]) {
        const rows = app.notices.channels().filter(item => item.id.startsWith('college:'));
        return out(rows, showList(rows, item => `${item.id}  ${item.name}`));
      }
      const channel = resolveNoticeChannel(app, words[0], true);
      const limit = int(value(options, 'limit', '20'), '条数', 1);
      const items = (await queryNotices(app, { channel, keyword: value(options, 'keyword'), refresh: Boolean(options.refresh) })).slice(0, limit);
      return out(items, showList(items, noticeLine, '暂无学院通知。'));
    },
  },
  route: {
    synopsis: '[direct | webvpn]', help: '查看或切换校园网直连与 WebVPN。',
    words: 1,
    async run({ app, words }) {
      const mode = words[0] ? oneOf(words[0], ['direct', 'webvpn'], '连接方式') : app.state.get().prefs.route;
      if (words[0]) await app.network.setRoute(mode);
      return out({ route: mode }, routeLabels[mode]);
    },
  },
};
const commands = new Map(Object.entries(commandDefinitions));

const sharedOptions = { help: flag, json: flag, version: flag, demo: flag };
const sharedShort = { '-h': 'help', '-V': 'version' };

function help(name?: string) {
  const command = name ? commands.get(name) : undefined;
  if (name && command) return `用法  superjlu ${name}${command.synopsis ? ' ' + command.synopsis : ''} [--json]\n${command.help}`;
  return ['用法  superjlu <命令> [选项]', ...Array.from(commands, ([key, item]) => `  ${key.padEnd(12)}${item.help}`),
    '  mcp         启动标准输入输出 MCP 服务。', '用 superjlu <命令> --help 查看选项。'].join('\n');
}

function splitCommand(argv: string[]) {
  const index = argv.findIndex(word => !['--json', '--help', '-h', '--version', '-V', '--demo'].includes(word));
  if (index < 0 || argv[index]?.startsWith('-')) return { rest: argv };
  return { name: argv[index], rest: [...argv.slice(0, index), ...argv.slice(index + 1)] };
}

export async function runCli(app: SuperJLU, argv: string[], io: CliIo): Promise<number> {
  const { name, rest } = splitCommand(argv);
  const json = rest.slice(0, rest.includes('--') ? rest.indexOf('--') : undefined).includes('--json');
  // F-5：人读输出统一去除控制字符（防终端转义注入）；raw（ICS）与 JSON 保持原值
  const emit = (output: Output) => io.out(json ? JSON.stringify(output.data) + '\n'
    : output.raw ? output.display : terminalText(output.display) + '\n');
  try {
    const key = name === 'fetch' ? 'sync' : name;
    const command = key ? commands.get(key) : undefined;
    const { options, words } = parseArgs(rest, { ...sharedOptions, ...command?.options }, { ...sharedShort, ...command?.short });
    if (options.version) {
      emit(out({ version: releaseVersion }, 'SuperJLU Atlas ' + releaseVersion));
      return 0;
    }
    if (options.help || !key) {
      if (words.length) throw new CliError('未知命令，请查看 --help。');
      const message = help(key);
      emit(out({ help: message }, message));
      return 0;
    }
    if (!command) throw new CliError(`未知命令 ${name}，请查看 --help。`);
    if (words.length > (command.words ?? 0)) throw new CliError(`参数过多。\n${help(key)}`);
    if (!app.state.get().ready) await app.init();
    const useDemo = Boolean(options.demo) && !app.state.get().demo;
    if (useDemo) await app.demo.enter();
    try {
      const result = await command.run({ app, options, words, io, emit });
      if (result) emit(result);
      return result?.code ?? 0;
    } finally {
      if (useDemo) await app.demo.exit();
    }
  } catch (error) {
    const expired = error instanceof SessionExpiredError
      || typeof error === 'object' && error !== null && 'code' in error && error.code === 'session-expired';
    const code = error instanceof CliError ? error.code : expired ? 3 : 1;
    const message = error instanceof Error ? error.message : expired ? loginHint : '操作失败。';
    if (json) emit(out({ error: { code, message } }, message));
    else io.err(terminalText(message) + '\n');
    return code;
  }
}
