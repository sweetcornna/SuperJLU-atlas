// FakeApp 的演示数据：以 jlu_toolkit/data/demo 为底，扩充为一学期（2026-2027-1，第 1 周周一 2026-09-07，20 周）。
// 全部为虚构数据（课名/教室取自 v1 演示数据，人名为"X老师"），不对应任何真实个人。
import type { Calendar, CampusLink, CompletionGroup, Exam, NoticeItem, OfficialGpa, Period, RoomMeta } from '../types.ts';

export const TERM: Calendar = { termId: '2026-2027-1', termName: '2026–2027 学年 第一学期', termStart: '2026-09-07', weeks: 20, source: 'school' };

export const PERIODS: Period[] = [
  ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'], ['13:30', '14:15'], ['14:25', '15:10'],
  ['15:30', '16:15'], ['16:25', '17:10'], ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'],
].map(([start, end], i) => ({ n: i + 1, start: start!, end: end! }));

const range = (a: number, b: number, step = 1) => Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, i) => a + i * step);

/** [课名, 教师, 地点, 星期, 开始节, 结束节, 周次] —— 前 13 行即 v1 demo/schedule.csv */
export const SCHOOL_ROWS: [string, string, string, number, number, number, number[]][] = [
  ['数据结构', '张老师', '逸夫楼A101', 1, 1, 2, range(1, 16)],
  ['操作系统', '李老师', '前卫北区B203', 3, 3, 4, range(1, 15, 2)],
  ['操作系统', '李老师', '前卫北区B203', 1, 5, 6, range(1, 16)],
  ['计算机网络', '王老师', '逸夫楼C305', 5, 5, 6, range(2, 16, 2)],
  ['计算机网络', '王老师', '逸夫楼C305', 2, 1, 2, range(1, 16)],
  ['概率论与数理统计', '赵老师', '经信楼D402', 2, 3, 4, range(1, 16)],
  ['大学英语', 'Smith', '外语楼210', 4, 1, 2, range(1, 16)],
  ['软件工程', '陈老师', '逸夫楼B208', 4, 5, 7, range(3, 14)],
  ['体育（羽毛球）', '刘老师', '南岭体育馆', 3, 7, 8, range(1, 16)],
  ['马克思主义基本原理', '周老师', '公教楼一区305', 5, 1, 2, range(1, 16)],
  ['算法设计与分析', '孙老师', '计算机楼301', 2, 7, 8, range(1, 16)],
  ['数据库系统', '吴老师', '计算机楼204', 3, 1, 2, range(1, 16)],
  ['形势与政策', '钱老师', '公教楼二区101', 1, 9, 10, range(4, 11)],
  ['编译原理', '郑老师', '计算机楼405', 4, 3, 4, range(1, 16)],
  ['编译原理实验', '郑老师', '计算机楼机房3', 5, 7, 8, range(6, 15)],
  ['数据库系统实验', '吴老师', '计算机楼机房1', 3, 9, 10, range(5, 12)],
];
/** 用户自己加的课（source=user） */
export const USER_ROWS: [string, string, string, number, number, number, number[]][] = [
  ['羽毛球社团训练', '', '南岭体育馆', 6, 3, 4, range(2, 16)],
];

/** 法定假日停课（国庆）与第 8 周的调课/停课，用于展示"调""停"标记 */
export const HOLIDAYS: Record<string, string> = {
  '2026-10-01': '国庆节放假', '2026-10-02': '国庆节放假', '2026-10-05': '国庆节放假', '2026-10-06': '国庆节放假', '2026-10-07': '国庆节放假',
};
export const MOVES: { name: string; week: number; from: [number, number, number]; to: [number, number, number]; place?: string; detail: string }[] = [
  { name: '计算机网络', week: 8, from: [5, 5, 6], to: [6, 5, 6], detail: '第8周 周五 第5-6节 调至 周六 第5-6节（教师出差）' },
];
export const CANCELS: { name: string; week: number; weekday: number; detail: string }[] = [
  { name: '体育（羽毛球）', week: 8, weekday: 3, detail: '第8周 周三 停课（校运动会）' },
];

/** [学期, 课名, 学分, 成绩, 性质, 教务单科绩点] —— 前 17 行为 v1 demo/grades.csv */
export const GRADE_ROWS: [string, string, number, string, string, number | null][] = [
  ['2024-2025-1', '高等数学A（上）', 5, '92', '必修', 4.0], ['2024-2025-1', '线性代数', 3, '88', '必修', 3.8], ['2024-2025-1', '大学物理', 4, '81', '必修', 3.1],
  ['2024-2025-1', '程序设计基础', 4, '95', '必修', 4.0], ['2024-2025-1', '大学英语Ⅰ', 3, '86', '必修', 3.6], ['2024-2025-1', '体育Ⅰ', 1, '优秀', '必修', 4.0],
  ['2024-2025-1', '思想道德与法治', 3, '90', '必修', 4.0], ['2024-2025-2', '高等数学A（下）', 5, '89', '必修', 3.9], ['2024-2025-2', '离散数学', 3, '93', '必修', 4.0],
  ['2024-2025-2', '大学英语Ⅱ', 3, '84', '必修', 3.4], ['2024-2025-2', '数字逻辑', 3, '79', '必修', 2.9], ['2024-2025-2', '体育Ⅱ', 1, '良好', '必修', 3.7],
  ['2024-2025-2', '军事理论', 2, '通过', '必修', null], ['2025-2026-1', '面向对象程序设计', 3, '96', '必修', 4.0], ['2025-2026-1', '计算机组成原理', 4, '87', '必修', 3.7],
  ['2025-2026-1', '复变函数', 2, '74', '选修', 2.4], ['2025-2026-1', '创新创业基础', 1, '通过', '选修', null],
  ['2025-2026-1', '中国近现代史纲要', 3, '85', '必修', 3.5], ['2025-2026-1', '大学英语Ⅲ', 2, '82', '必修', 3.2], ['2025-2026-1', '体育Ⅲ', 1, '优秀', '必修', 4.0],
  ['2025-2026-2', '汇编语言', 3, '91', '必修', 4.0], ['2025-2026-2', '概率论基础', 3, '77', '必修', 2.7], ['2025-2026-2', '数据可视化', 2, '中等', '选修', 2.7],
  ['2025-2026-2', '计算机图形学', 3, '83', '限选', 3.3], ['2025-2026-2', '毛泽东思想和中国特色社会主义理论体系概论', 5, '88', '必修', 3.8],
  ['2025-2026-2', '大学英语Ⅳ', 2, '80', '必修', 3.0], ['2025-2026-2', '体育Ⅳ', 1, '良好', '必修', 3.7], ['2025-2026-2', '人工智能导论', 2, '94', '选修', 4.0],
];

export const EXAM_ROWS: [string, string, string, string, string, string][] = [
  ['概率论与数理统计', '2026-10-17T13:30', '2026-10-17T15:30', '经信楼D402', '18', '期中考试'],
  ['数据结构', '2026-11-03T08:00', '2026-11-03T10:00', '逸夫楼A101', '23', '期中考试'],
  ['操作系统', '2026-12-28T13:30', '2026-12-28T15:30', '前卫北区B203', '07', '期末考试'],
  ['计算机网络', '2027-01-06T09:00', '2027-01-06T11:00', '逸夫楼C305', '41', '期末考试'],
  ['编译原理', '2027-01-08T13:30', '2027-01-08T15:30', '计算机楼405', '12', '期末考试'],
  ['大学英语', '', '', '', '', '期末考试'],
];

export const OFFICIAL_GPA: OfficialGpa = {
  source: '教务系统 · 学业成绩总览（示例）', fetchedAt: '2026-10-26T21:14:00',
  items: [
    { key: 'PPJDCX', label: '平均学分绩点（初修）', value: '3.612' }, { key: 'PPJDZG', label: '平均学分绩点（最高）', value: '3.640' },
    { key: 'BXKPPJD', label: '必修课平均学分绩点', value: '3.701' }, { key: 'JQPJF', label: '加权平均分', value: '87.35' },
    { key: 'BXKHDXF', label: '必修课已获学分', value: '42' }, { key: 'XXKHDXF', label: '选修课已获学分', value: '9' },
  ],
};

const g = (code: string, name: string, required: number, earned: number, inProgress = 0): CompletionGroup => ({ code, name, required, earned, inProgress, courses: [], children: [] });
export const COMPLETION_GROUPS: CompletionGroup[] = [
  g('B01', '通识教育必修课', 21, 12, 3), g('B02', '通识教育选修课', 12, 3, 0), g('A02', '学科基础课', 36, 20, 4),
  g('A03', '专业必修课', 62, 14, 16), g('A04', '专业选修课', 24, 0, 2), g('C01', '实践教学环节', 10, 2, 2),
];

export const ROOM_META: RoomMeta = {
  campuses: [{ id: '01', name: '前卫南区' }, { id: '02', name: '前卫北区' }, { id: '03', name: '南岭校区' }, { id: '04', name: '新民校区' }, { id: '05', name: '朝阳校区' }, { id: '06', name: '南湖校区' }],
  buildings: [
    { id: 'yf', name: '逸夫楼', campusId: '01' }, { id: 'jx', name: '经信楼', campusId: '01' }, { id: 'gj1', name: '公教楼一区', campusId: '01' },
    { id: 'gj2', name: '公教楼二区', campusId: '01' }, { id: 'jsj', name: '计算机楼', campusId: '02' }, { id: 'bq', name: '前卫北区教学楼', campusId: '02' },
    { id: 'nl', name: '南岭教学楼', campusId: '03' },
  ],
  types: [{ id: 'dmt', name: '多媒体教室' }, { id: 'pt', name: '普通教室' }, { id: 'jf', name: '机房' }],
};

export const NOTICE_ROWS: [NoticeItem['source'], string, string, string, boolean][] = [
  ['oa', '关于2026年国庆节放假安排的通知', '校长办公室', '2026-09-24T16:20', true],
  ['oa', '关于开展2026年秋季学期教学检查工作的通知', '教务处', '2026-10-20T09:05', false],
  ['oa', '2026—2027学年第一学期期末考试安排（第一批）', '教务处', '2026-10-26T14:30', false],
  ['oa', '图书馆中心馆11月开放时间调整', '图书馆', '2026-10-25T11:00', false],
  ['college:cs', '计算机科学与技术学院2027届推免工作实施细则', '计算机科学与技术学院', '2026-09-15T10:00', true],
  ['college:cs', '关于举办第十二届程序设计竞赛校内选拔赛的通知', '计算机科学与技术学院', '2026-10-22T15:40', false],
  ['oa', '校园网出口带宽扩容期间短时断网说明', '信息化中心', '2026-10-23T18:00', false],
  ['oa', '2026年秋季学期学生体质健康测试安排', '体育学院', '2026-10-19T08:30', false],
  ['college:math', '数学学院学术报告：随机矩阵与大数据', '数学学院', '2026-10-21T13:00', false],
  ['oa', '关于做好冬季校园安全工作的提醒', '保卫处', '2026-10-27T08:10', false],
];

export const CAMPUS_LINKS: CampusLink[] = [
  { id: 'jwxt', name: '本科教务', desc: '选课、成绩、培养方案', url: 'https://iedu.jlu.edu.cn/', needsVpnOffCampus: true, sso: true },
  { id: 'ilearn', name: '学在吉大', desc: '课程平台、作业', url: 'https://ilearn.jlu.edu.cn/', needsVpnOffCampus: false, sso: true },
  { id: 'lib', name: '图书馆', desc: '馆藏检索、座位预约', url: 'https://lib.jlu.edu.cn/', needsVpnOffCampus: false, sso: false },
  { id: 'pay', name: '校园缴费', desc: '学费、网费', url: 'https://pay.jlu.edu.cn/', needsVpnOffCampus: false, sso: false },
];

export const EXAM_STATUS = (e: Pick<Exam, 'date' | 'start' | 'end'>, nowIso: string): Exam['status'] => {
  if (!e.date || !e.start || !e.end) return 'unscheduled';
  const s = e.date + 'T' + e.start, en = e.date + 'T' + e.end;
  return nowIso < s ? 'upcoming' : nowIso < en ? 'ongoing' : 'finished';
};
