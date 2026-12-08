const name = '专业英语';
const term = '2025-2026-1';
const grade = (code, score = 90, label = name) => ({ KCH: code, KCM: label, XF: 2, ZCJ: score, XNXQDM: term });
const course = (code, fields = {}) => ({ KCH: code, KCM: name, KZH: 'G', KZM: '专业必修', XF: 2, ...fields });
const groupRows = [
  { KZH: 'G', KZM: '专业必修', YQXF: 10, WCXF: 0 },
  { KZH: 'H', KZM: '公共必修', YQXF: 2, WCXF: 0 },
];
const matrix = [];
for (const [label, grades, match, substituteMatch] of [
  ['同课程号', [grade('ENG201')], true, true],
  ['不同号且同名唯一', [grade('ENG101')], true, true],
  ['同名多条不同号', [grade('ENG301', 80), grade('ENG101')], false, true],
  ['成绩无课程号', [grade('')], true, true],
]) {
  for (const raw of ['已修', '未修', '']) {
    for (const substitute of [false, true]) {
      const linked = substitute ? substituteMatch : match;
      matrix.push({
        title: [label, raw || '无状态', substitute ? '有替代' : '无替代'].join(' · '),
        plan: [course('ENG201', { XDZTDM_DISPLAY: raw, ...(substitute ? { RDKCH: 'ENG101' } : {}) })],
        grades,
        expected: [['ENG201', raw || (linked ? '已修' : '未修'), linked ? '90' : '']],
        v1Compatible: !raw && !substitute && match,
      });
    }
  }
}
const slot = (code, fields = {}) => ({ KCH: code, JXBID: code && `CLASS-${code}`, KCM: name, SKXQ: 1, KSJC: 1, JSJC: 2, SKZC: '11', ...fields });
for (const [title, plan, slots, expected] of [
  ['课表同课程号已选', [course('ENG201')], [slot('ENG201', { KCM: '专业英语（上）' })], [['ENG201', '在修', '']]],
  ['课表只选两门同名课中的一门', [course('ENG101', { SFXK: '1' }), course('ENG201', { SFXK: '0' })],
    [slot('ENG101')], [['ENG101', '在修', ''], ['ENG201', '未修', '']]],
  ['同名唯一但两侧课程号不同', [course('ENG201')], [slot('ENG101')], [['ENG201', '未修', '']]],
  ['课表无课程号且同名唯一', [course('ENG201')], [slot('')], [['ENG201', '在修', '']]],
  ['方案无课程号且同名唯一', [course('')], [slot('ENG101')], [['', '在修', '']]],
  ['课表无课程号且方案课同名', [course('ENG101'), course('ENG201')], [slot('')], [['ENG101', '未修', ''], ['ENG201', '未修', '']]],
  ['方案无课程号且课表两门同名', [course('')], [slot('ENG101'), slot('ENG201')], [['', '未修', '']]],
  ['方案无课程号且同一门课有两个时段', [course('')], [slot('ENG101'), slot('ENG101', { SKXQ: 2 })], [['', '在修', '']]],
  ['方案标记已选且课表无对应时段', [course('ENG201', { SFXK: '1' })], [], [['ENG201', '在修', '']]],
]) matrix.push({ title: 'R15-2 · ' + title, plan, slots, grades: [], expected });
for (const [field, flag, status, v1Compatible] of [
  ['SFTG', '1', '已修', true], ['SFTG', '否', '未通过'], ['SFTG', '0', '未通过'],
  ['SFWC', '是', '已修'], ['SFWC', '0', '未修'], ['SFXD', '1', '已修'], ['SFXD', '否', '未修'],
  ['XDZTDM', '1', '在修'], ['XDZTDM', '0', '在修'],
]) matrix.push({ title: `R15-4 · ${field}=${flag} · 无成绩、方案已选`,
  plan: [course('ENG201', { [field]: flag, SFXK: '1' })], grades: [], expected: [['ENG201', status, '']], v1Compatible });
const examples = [
  {
    title: '审查复现：同名专业英语分属两组，未修筛选仍显示 ENG201',
    plan: [course('ENG101', { KZH: 'H', KZM: '公共必修' }), course('ENG201', { XDZT: '未修' })],
    grades: [grade('ENG101')],
    expected: [['ENG101', '已修', '90'], ['ENG201', '未修', '']],
    otherEarned: 2,
  },
  {
    title: '两门方案课程同名，双方缺号时也不能借出唯一的成绩',
    plan: [course(''), course('ENG201')],
    grades: [grade('')],
    expected: [['', '未修', ''], ['ENG201', '未修', '']],
  },
  {
    title: '方案无课程号，仅有一门同名课程',
    plan: [course('')],
    grades: [grade('ENG101')],
    expected: [['', '已修', '90']],
    v1Compatible: true,
  },
  {
    title: '课程号优先于先出现的替代、同名候选',
    plan: [course('ENG201', { TDKCH: 'ENG101' }), course('ENG101', { KCM: '学术英语' })],
    grades: [grade('ENG101')],
    expected: [['ENG201', '未修', ''], ['ENG101', '已修', '90']],
  },
  {
    title: '替代号优先于无号同名，并且同一成绩只使用一次',
    plan: [course(''), course('ENG201', { KCM: '学术英语', TDKCH: 'ENG101', TDKCH_DISPLAY: '专业英语' }),
      course('ENG301', { KCM: '英语写作', RDKCH: 'ENG101' })],
    grades: [grade('ENG101')],
    expected: [['', '未修', ''], ['ENG201', '已修', '90'], ['ENG301', '未修', '']],
  },
  {
    title: '教务标未修时保留课程自己的成绩字段',
    plan: [course('ENG201', { XDZTDM: '02', XDZT: '未修', CJ: '90', SFXK: '1' })],
    grades: [grade('ENG201')],
    expected: [['ENG201', '未修', '90']],
  },
  {
    title: '教务标已修时保留匹配到的低分成绩',
    plan: [course('ENG201', { XDZTDM_DISPLAY: '已修' })],
    grades: [grade('ENG201', 45)],
    expected: [['ENG201', '已修', '45']],
  },
];
module.exports = { matrix, examples, groupRows };
