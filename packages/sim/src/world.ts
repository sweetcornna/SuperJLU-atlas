// 合成的"真实规模学生"与学校数据（确定性：同一 seed 生成同一份数据）。
// 字段名按吉大 EMAP / OA 真实接口（见 docs/rewrite/inventory/core.md §2、§5 与 tests/fixtures/replay），值全部虚构。
import { rng, type Rng } from './rng.ts';

export interface Account { username: string; password: string; name: string; xh: string; twoFactor: boolean }
export type Row = Record<string, unknown>;
export interface Notice { id: string; channel: string; title: string; dept: string; time: string; pinned: boolean; attachments: { saveName: string; title: string }[]; images: number; body: string }
export interface World {
  seed: number;
  accounts: Account[];
  term: string; termStart: string; today: string;
  student: { XH: string; XM: string; PYFADM: string; PYFAMC: string; BYNJDM: string; XZNJ: string; YXDM: string; ZYDM: string; BJDM: string };
  periods: Row[]; calendar: Row; schedule: Row[]; grades: Row[]; exams: Row[]; adjustments: Row[];
  officialGpa: Row; completion: Row; completionGroups: Row[]; planCourses: Row[]; planTree: Row[]; planRow: Row;
  rooms: { campuses: { id: string; name: string }[]; buildings: { id: string; name: string; campus: string }[]; types: { id: string; name: string }[]; list: Row[] };
  notices: Notice[]; oaChannels: { id: string; name: string }[];
  release: { tag: string; body: string; published: string };
}

const COURSE_POOL = ['高等数学A（上）', '高等数学A（下）', '线性代数', '概率论与数理统计', '大学物理（上）', '大学物理（下）', '大学物理实验', '程序设计基础', '数据结构', '离散数学',
  '计算机组成原理', '操作系统', '计算机网络', '数据库系统原理', '编译原理', '软件工程', '算法设计与分析', '人工智能导论', '机器学习', '计算机图形学',
  '数字逻辑', '形式语言与自动机', '信息安全导论', '分布式系统', '嵌入式系统', '数值分析', '复变函数', '大学英语（一）', '大学英语（二）', '大学英语（三）',
  '大学英语（四）', '思想道德与法治', '中国近现代史纲要', '马克思主义基本原理', '毛泽东思想和中国特色社会主义理论体系概论', '形势与政策', '体育（一）', '体育（二）', '体育（三）', '体育（四）',
  '军事理论', '创新创业基础', '大学生心理健康', '计算机系统结构', '移动应用开发', 'Web 前端开发', '云计算技术', '大数据处理', '计算机视觉', '自然语言处理',
  '数学建模', '运筹学', '电路分析基础', '模拟电子技术', '信号与系统', '科技写作', '专业英语', '工程伦理', '项目管理', '人机交互'];
const TEACHERS = ['王建国', '李明', '张伟', '刘洋', '陈静', '杨帆', '赵磊', '黄丽', '周涛', '吴敏', '徐峰', '孙悦', '马超', '朱琳', '胡斌', '郭强', '林雪', '何鹏', '高原', '罗晨'];
const DEPTS = ['本科生院', '研究生院', '党委办公室', '校长办公室', '财务处', '人事处', '学生工作部', '保卫处', '图书馆', '信息化中心', '后勤保障部', '国际合作与交流处', '科学技术处', '团委', '体育学院', '校医院'];
const NOTICE_TOPICS = ['关于做好{y}年寒假学生离校工作的通知', '关于开展{y}年度学生资助工作的通知', '关于举办第{n}届学术报告会的通知', '关于图书馆系统升级暂停服务的通知', '关于{y}年元旦放假安排的通知',
  '关于校园网络设备维护的通知', '关于组织参加全国大学英语四六级考试的通知', '关于开展实验室安全检查的通知', '关于公布{y}年度优秀学生名单的公示', '关于举办校园招聘会的通知',
  '关于调整校车运行时间的通知', '关于开展冬季消防安全教育的通知', '关于{y}年度教职工体检安排的通知', '关于征集本科教学改革项目的通知', '关于期末考试安排的通知'];

function weeksBitmap(weeks: number[], len = 20): string { let s = ''; for (let i = 1; i <= len; i++) s += weeks.includes(i) ? '1' : '0'; return s; }
const range = (a: number, b: number, step = 1) => { const o: number[] = []; for (let i = a; i <= b; i += step) o.push(i); return o; };
const pad = (n: number) => String(n).padStart(2, '0');
function addDays(iso: string, d: number): string { const t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); }
const WEEKDAY = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function makeSchedule(r: Rng, term: string, names: string[]): Row[] {
  const rows: Row[] = [];
  const cells = r.shuffle(range(1, 5).flatMap(d => [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]].map(p => [d, ...p] as [number, number, number])));
  let ci = 0;
  names.forEach((name, i) => {
    const kch = 'KC' + String(100000 + i * 37).slice(-6);
    const jxbid = `${term}${kch}-${pad(r.int(1, 12))}`;
    const teacher = r.pick(TEACHERS), tno = String(r.int(10000, 99999));
    const room = `${r.pick(['逸夫楼', '经信楼', '第三教学楼', '萃文楼', '鼎新楼'])}${r.pick(['A', 'B', 'C', ''])}${r.int(1, 5)}${pad(r.int(1, 20))}`;
    const slots = i < 10 ? 2 : 1;
    const weekSets = [range(1, 16), range(1, 8), range(9, 16), range(1, 15, 2), range(2, 16, 2), range(1, 12)];
    for (let k = 0; k < slots; k++) {
      const cell = cells[ci++ % cells.length]!;
      const weeks = k === 1 && r.chance(0.5) ? range(1, 15, 2) : r.pick(weekSets);
      rows.push({ KCM: name, KCH: kch, JXBID: jxbid, SKJS: `${teacher}/${tno}`, JASMC: room, SKXQ: cell[0], KSJC: cell[1], JSJC: cell[2],
        SKZC: weeksBitmap(weeks), ZCMC: `${weeks[0]}-${weeks[weeks.length - 1]}周`, XNXQDM: term, ISTK: '0', KXH: pad(r.int(1, 9)), XF: r.pick([1, 2, 2.5, 3, 4]) });
    }
  });
  return rows;
}

function makeGrades(r: Rng, terms: string[], pool: string[]): Row[] {
  const rows: Row[] = [];
  const LEVEL = [['优秀', 95, 4.0], ['良好', 85, 3.5], ['中等', 75, 2.5], ['及格', 65, 1.5], ['不及格', 0, 0]] as const;
  let idx = 0;
  const add = (term: string, name: string, opts: { kind?: 'num' | 'level' | 'pass'; score?: number; retake?: boolean; credit?: number } = {}) => {
    const kind = opts.kind ?? 'num';
    const credit = opts.credit ?? r.pick([1, 1.5, 2, 2, 3, 3, 4, 5]);
    const kch = 'KC' + String(200000 + (pool.indexOf(name) + 1) * 53).slice(-6);
    const nature = /思想|马克思|毛泽东|中国近现代|形势|体育|英语|军事|高等数学|线性代数|大学物理|程序设计|数据结构/.test(name) ? ['01', '必修'] : r.pick([['01', '必修'], ['02', '选修'], ['03', '限选'], ['04', '任选']] as const);
    const row: Row = { KCM: name, KCH: kch, KXH: pad(r.int(1, 9)), XNXQDM: term, XNXQDM_DISPLAY: term, XF: credit, KCXZDM: nature[0], KCXZDM_DISPLAY: nature[1],
      KCLBDM_DISPLAY: r.pick(['理论课', '实践课', '实验课']), KSLXDM_DISPLAY: r.pick(['考试', '考查']), SFYX: '1', SFYX_DISPLAY: '是',
      CXCKDM: opts.retake ? '02' : '01', CXCKDM_DISPLAY: opts.retake ? '重修' : '初修', WID: 'G' + (++idx) };
    if (kind === 'num') {
      const s = opts.score ?? r.int(61, 98);
      row.ZCJ = s; row.XSZCJMC = String(s); row.DJCJLXDM = '01';
      row.XFJD = s >= 60 ? Math.round((s >= 90 ? 4 : s >= 60 ? (s - 50) / 10 : 0) * 10) / 10 : 0;
    } else if (kind === 'level') {
      const lv = opts.score === 0 ? LEVEL[4] : r.pick(LEVEL.slice(0, 4));
      row.ZCJ = null; row.XSZCJMC = lv[0]; row.DJCJMC = lv[0]; row.DJCJLXDM = '02'; row.XFJD = lv[2];
    } else {
      row.ZCJ = null; row.XSZCJMC = '合格'; row.DJCJMC = '合格'; row.DJCJLXDM = '03'; row.XFJD = null;
    }
    rows.push(row);
  };
  const names = r.shuffle(pool.slice());
  let n = 0;
  for (const [ti, term] of terms.entries()) {
    for (let k = 0; k < 13; k++) {
      const name = names[n++ % names.length]!;
      const kind = /体育|军事|形势|心理/.test(name) ? (r.chance(0.5) ? 'pass' : 'level') : (k % 6 === 5 ? 'level' : 'num');
      add(term, name, { kind });
    }
    if (ti === 1) add(term, '数值分析', { score: 52 });                       // 不及格 → 次年重修
    if (ti === 3) add(term, '数值分析', { score: 74, retake: true });
    if (ti === 2) add(term, '复变函数', { score: 45 });
    if (ti === 4) add(term, '复变函数', { score: 68, retake: true });
    if (ti === 0) add(term, '新生研讨课', { kind: 'pass', credit: 0 });        // 0 学分
  }
  return rows.slice(0, 80);
}

function makeExams(r: Rng, term: string, names: string[]): Row[] {
  const rows: Row[] = [];
  const dates = ['2026-11-10', '2026-11-18', '2026-11-26', '2026-12-21', '2026-12-24', '2026-12-28', '2026-12-30', '2027-01-04', '2027-01-06', '2027-01-08', '2027-01-11'];
  names.slice(0, 12).forEach((name, i) => {
    const room = `${r.pick(['逸夫楼', '经信楼', '第三教学楼'])}${r.pick(['A', 'B', 'C'])}${r.int(1, 5)}${pad(r.int(1, 20))}`;
    if (i === 11) { rows.push({ KCM: name, KCH: 'KC' + i, XNXQDM: term, KSSJMS: '', KSRQ: '', JASMC: '', ZWH: '', KSMC: '期末考试' }); return; }
    const d = dates[i]!, h = r.pick([8, 10, 13, 15, 18]);
    const wd = WEEKDAY[new Date(d + 'T00:00:00Z').getUTCDay()];
    rows.push({ KCM: name, KCH: 'KC' + i, XNXQDM: term, KSRQ: d + ' 00:00:00', KSSJMS: `${d} ${pad(h)}:${h === 18 ? '30' : '00'}-${pad(h + 2)}:${h === 18 ? '30' : '00'}(${wd})`,
      JASMC: room, ZWH: String(r.int(1, 60)), KSMC: i < 3 ? '期中考试' : '期末考试', KSRWMC: name + '考试' });
  });
  return rows;
}

function makeRooms(r: Rng) {
  const campuses = [['01', '前卫南区'], ['02', '南岭校区'], ['03', '新民校区'], ['04', '朝阳校区'], ['05', '南湖校区'], ['06', '和平校区']].map(([id, name]) => ({ id: id!, name: name! }));
  const BUILD = ['逸夫楼', '经信楼', '第一教学楼', '第二教学楼', '第三教学楼', '萃文楼', '鼎新楼', '李四光楼', '匡亚明楼', '文苑楼', '理科楼', '工学楼'];
  const buildings: { id: string; name: string; campus: string }[] = [];
  campuses.forEach((c, ci) => { const n = ci < 2 ? 8 : 4; for (let i = 0; i < n; i++) buildings.push({ id: `${c.id}${pad(i + 1)}`, name: `${c.name.replace(/校区|南区/, '')}-${BUILD[(ci * 3 + i) % BUILD.length]}`, campus: c.id }); });
  const types = [['01', '多媒体教室'], ['02', '普通教室'], ['03', '阶梯教室'], ['04', '计算机机房'], ['05', '语音室'], ['06', '研讨室']].map(([id, name]) => ({ id: id!, name: name! }));
  const list: Row[] = [];
  for (const b of buildings) {
    const floors = r.int(3, 6), per = r.int(5, 10);
    for (let f = 1; f <= floors; f++) for (let k = 1; k <= per; k++) {
      const t = r.chance(0.7) ? types[r.int(0, 2)]! : r.pick(types);
      const seats = t.id === '03' ? r.int(150, 300) : t.id === '06' ? r.int(12, 30) : r.int(40, 120);
      list.push({ JASDM: `${b.id}${f}${pad(k)}`, JASMC: `${b.name.split('-')[1]}${f}${pad(k)}`, JXLDM: b.id, JXLDM_DISPLAY: b.name, XXXQDM: b.campus,
        XXXQDM_DISPLAY: campuses.find(c => c.id === b.campus)!.name, JASLXDM: t.id, JASLXDM_DISPLAY: t.name, SKZWS: seats, KSZWS: Math.floor(seats / 2) });
    }
  }
  return { campuses, buildings, types, list };
}

function makeNotices(r: Rng, n: number, today: string): Notice[] {
  const out: Notice[] = [];
  let id = 71800000;
  for (let i = 0; i < n; i++) {
    id -= r.int(3, 900);
    const daysAgo = Math.floor(i * 0.9) + (i > 0 ? r.int(0, 1) : 0);
    const d = addDays(today, -daysAgo);
    const time = daysAgo === 0 ? `今天&nbsp;&nbsp; ${pad(r.int(8, 17))}:${pad(r.int(0, 59))}` : daysAgo === 1 ? `昨天&nbsp;&nbsp; ${pad(r.int(8, 17))}:${pad(r.int(0, 59))}` : d;
    const title = r.pick(NOTICE_TOPICS).replace('{y}', d.slice(0, 4)).replace('{n}', String(r.int(2, 30)));
    const attachments = r.chance(0.3) ? range(1, r.int(1, 3)).map(k => ({ saveName: `${d.replace(/-/g, '')}${String(id).slice(-6)}${k}.${r.pick(['pdf', 'docx', 'xlsx'])}`, title: `附件${k}：${title.slice(2, 14)}.${r.pick(['pdf', 'docx', 'xlsx'])}` })) : [];
    const paras = range(1, r.int(3, 8)).map(k => `<p style="text-indent:2em">${k}. 各单位要高度重视，认真组织，确保${title.slice(2, 12)}相关工作有序开展。如有疑问请联系${r.pick(DEPTS)}，电话 8516${r.int(1000, 9999)}。</p>`).join('\n');
    out.push({ id: String(id), channel: '179577', title: (i < 4 ? '' : '') + title, dept: r.pick(DEPTS), time, pinned: i < 4, attachments, images: r.chance(0.15) ? r.int(1, 3) : 0, body: paras });
  }
  return out;
}

export function buildWorld(seed = 20261207, opts: { today?: string; notices?: number } = {}): World {
  const r = rng(seed);
  const term = '2026-2027-1', termStart = '2026-09-07';
  const today = opts.today ?? '2026-12-07';
  const student = { XH: '55230817', XM: '模拟学生', PYFADM: 'FA2023-0817', PYFAMC: '2023级软件工程专业培养方案', BYNJDM: '2027', XZNJ: '2023', YXDM: '055', ZYDM: '0817', BJDM: '552308' };
  const pool = COURSE_POOL;
  const current = r.shuffle(pool.slice()).slice(0, 25);
  const PERIODS: [string, string][] = [['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'], ['13:30', '14:15'], ['14:25', '15:10'], ['15:30', '16:15'], ['16:25', '17:10'], ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05']];
  const periods: Row[] = PERIODS.flatMap(([a, b], i) => [
    { DM: String(i + 1), MC: `第${i + 1}节`, KSSJ: a.replace(':', ''), JSSJ: b.replace(':', ''), XXXQ: '01', SFSY: '1', PX: i + 1 },
    { DM: String(i + 1), MC: `第${i + 1}节`, KSSJ: a, JSSJ: b, XXXQ: '02', SFSY: '1', PX: i + 1 },
  ]).concat([{ DM: '12', MC: '第12节', KSSJ: '21:15', JSSJ: '22:00', XXXQ: '01', SFSY: '0', PX: 12 }]);
  const schedule = makeSchedule(r, term, current);
  const terms = ['2023-2024-1', '2023-2024-2', '2024-2025-1', '2024-2025-2', '2025-2026-1', '2025-2026-2'];
  const grades = makeGrades(r, terms, pool.filter(n => !current.includes(n)));
  const exams = makeExams(r, term, current);
  const adjustments: Row[] = [
    { KCM: current[0], KCH: schedule[0]!.KCH, JXBID: schedule[0]!.JXBID, SKXQ: schedule[0]!.SKXQ, KSJC: schedule[0]!.KSJC, JSJC: schedule[0]!.JSJC, ZCMC: '10周', SKZC: weeksBitmap([10], 12),
      XSKXQ: 6, XKSJC: 3, XJSJC: 4, XZCMC: '10周', XSKZC: weeksBitmap([10], 19), XJASMC: '前卫-逸夫楼-A301', XJASDM_DISPLAY: '前卫-逸夫楼-A301', SQSJ: '2026-11-02 10:12:00', XSKJS: '', TKLXDM: '01', TKLXDM_DISPLAY: '调课', SFECTK: '0' },
    { KCM: current[1], KCH: schedule[2]!.KCH, JXBID: schedule[2]!.JXBID, SKXQ: schedule[2]!.SKXQ, KSJC: schedule[2]!.KSJC, JSJC: schedule[2]!.JSJC, ZCMC: '12周', SKZC: weeksBitmap([12], 12),
      XSKXQ: '', XKSJC: '', XJSJC: '', XZCMC: '', XSKZC: '', XJASMC: '', SQSJ: '2026-11-20 08:30:00', XSKJS: '', TKLXDM: '02', TKLXDM_DISPLAY: '停课', SFECTK: '0' },
    { KCM: current[2], KCH: schedule[4]!.KCH, JXBID: schedule[4]!.JXBID, SKXQ: schedule[4]!.SKXQ, KSJC: schedule[4]!.KSJC, JSJC: schedule[4]!.JSJC, ZCMC: '14-16周', SKZC: weeksBitmap([14, 15, 16], 16),
      XSKXQ: schedule[4]!.SKXQ, XKSJC: schedule[4]!.KSJC, XJSJC: schedule[4]!.JSJC, XZCMC: '14-16周', XSKZC: weeksBitmap([14, 15, 16], 19), XJASMC: '前卫-经信楼-B210', SQSJ: '2026-11-28 16:40:00', XSKJS: '周涛/30211', TKLXDM: '03', TKLXDM_DISPLAY: '换教室', SFECTK: '0' },
  ];
  const calendar: Row = { XN: '2026-2027', XQ: '1', XNXQDM: term, XQKSRQ: termStart + ' 00:00:00', XQJSRQ: '2027-01-24 00:00:00', ZZC: 20, ZJXZC: 18 };
  const officialGpa: Row = { WID: 'W-GPA', XH: student.XH, XM: student.XM, ZGCJGPA: '3.482', CJDPM: '37/212', XZNJ: '2023', XZNJ_DISPLAY: '2023级', YXDM: student.YXDM, YXDM_DISPLAY: '软件学院',
    ZYDM: student.ZYDM, ZYDM_DISPLAY: '软件工程', BJDM: student.BJDM, BJDM_DISPLAY: '软件2308班', SFFB: '1' };
  // 学业完成：课组树（父子）+ 课程明细
  const groups = [['G0', '通识教育课程', '', 50], ['G01', '思想政治理论', 'G0', 17], ['G02', '大学英语', 'G0', 12], ['G03', '体育', 'G0', 4], ['G1', '学科基础课程', '', 48], ['G2', '专业课程', '', 46],
    ['G21', '专业必修', 'G2', 30], ['G22', '专业选修', 'G2', 16], ['G3', '实践教学', '', 22], ['G4', '通识选修', '', 8]] as const;
  const planCourses: Row[] = [];
  const doneNames = new Map(grades.map(g => [g.KCM as string, g]));
  const allPlan = [...new Set([...pool.slice(0, 60)])];
  allPlan.forEach((name, i) => {
    const g = doneNames.get(name);
    const kzh = /思想|马克思|毛泽东|中国近现代|形势/.test(name) ? 'G01' : /英语/.test(name) ? 'G02' : /体育/.test(name) ? 'G03'
      : /高等数学|线性代数|概率|物理|离散|程序设计|数值|复变/.test(name) ? 'G1' : /实验|项目|写作/.test(name) ? 'G3' : i % 3 === 0 ? 'G22' : i % 7 === 0 ? 'G4' : 'G21';
    const inProgress = current.includes(name);
    const passed = g && (typeof g.ZCJ !== 'number' || (g.ZCJ as number) >= 60) && g.XSZCJMC !== '不及格';
    planCourses.push({ KCH: 'KC' + String(200000 + (i + 1) * 53).slice(-6), KCM: name, XF: (g?.XF as number) ?? r.pick([2, 3, 4]), XS: r.pick([32, 48, 64]), KZH: kzh,
      CJ: g ? String(g.ZCJ ?? g.XSZCJMC) : '', ZSCJ: g ? String(g.ZCJ ?? g.XSZCJMC) : '', SFTG: passed ? '1' : '0', SFTG_DISPLAY: passed ? '是' : '否', SFXK: inProgress || g ? '1' : '0',
      KCXZDM: kzh === 'G22' || kzh === 'G4' ? '02' : '01', KCXZDM_DISPLAY: kzh === 'G22' || kzh === 'G4' ? '选修' : '必修', KCLBDM_DISPLAY: '理论课', KSLXDM_DISPLAY: '考试',
      XNXQDM: (g?.XNXQDM as string) ?? (inProgress ? term : ''), XNXQDM_DISPLAY: (g?.XNXQDM as string) ?? (inProgress ? term : ''), RDKCH: '', TDKCH: '', XH: student.XH, PYFADM: student.PYFADM, WID: 'P' + i });
  });
  const earnedOf = (code: string) => planCourses.filter(c => c.KZH === code && c.SFTG === '1').reduce((s, c) => s + (c.XF as number), 0);
  const planTree: Row[] = groups.map(([KZH, KZM, FKZH, YQXF]) => {
    const kids = groups.filter(g => g[2] === KZH).map(g => g[0]);
    const WCXF = kids.length ? kids.reduce((s, k) => s + earnedOf(k), 0) : earnedOf(KZH);
    return { KZH, KZM, FKZH, YQXF, WCXF, PYFADM: student.PYFADM };
  });
  const completionGroups: Row[] = planTree.map(g => ({ KZH: g.KZH, KZM: g.KZM, FKZH: g.FKZH, YQXF: g.YQXF, WCXF: g.WCXF, WCMS: planCourses.filter(c => c.KZH === g.KZH && c.SFTG === '1').length,
    SFTG: (g.WCXF as number) >= (g.YQXF as number) ? '1' : '0', KCXZDM_DISPLAY: '必修', XH: student.XH, PYFADM: student.PYFADM }));
  const totalReq = groups.filter(g => !g[2]).reduce((s, g) => s + g[3], 0);
  const totalDone = planTree.filter(g => !g.FKZH).reduce((s, g) => s + (g.WCXF as number), 0);
  const completion: Row = { XH: student.XH, PYFADM: student.PYFADM, PYFAMC: student.PYFAMC, BYNJDM: student.BYNJDM, SCLBDM: '04', YQXF: totalReq, WCXF: totalDone, XKXF: totalDone + 52,
    CZSJ: '2026-12-01 09:30:15', JSSFTG: '0', ZSSFTG: '0' };
  const planRow: Row = { XH: student.XH, PYFADM: student.PYFADM, PYFAMC: student.PYFAMC, ZSYQXF: totalReq, YWCXF: totalDone, XDLXDM: '01', XDLXDM_DISPLAY: '主修', BYNJDM: student.BYNJDM };
  return {
    seed, term, termStart, today,
    accounts: [
      { username: 'simstu', password: 'Sim-Passw0rd!', name: student.XM, xh: student.XH, twoFactor: true },
      { username: 'simnofa', password: 'NoFactor#2026', name: '免二次认证学生', xh: '55230818', twoFactor: false },
    ],
    student, periods, calendar, schedule, grades, exams, adjustments, officialGpa, completion, completionGroups, planCourses, planTree, planRow,
    rooms: makeRooms(r), notices: makeNotices(r, opts.notices ?? 200, today),
    oaChannels: [{ id: '179577', name: '校内通知' }, { id: '179578', name: '学术活动' }, { id: '179579', name: '招标公告' }],
    release: { tag: 'v2.0.0', body: '模拟器发布说明：修复若干问题。', published: '2026-12-01T08:00:00Z' },
  };
}
