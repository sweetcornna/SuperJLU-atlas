const name = '专业英语';
const term = '2025-2026-1';
const grade = (code, score = 90, label = name) => ({ KCH: code, KCM: label, XF: 2, ZCJ: score, XNXQDM: term });
const course = (code, fields = {}) => ({ KCH: code, KCM: name, KZH: 'G', KZM: '专业必修', XF: 2, ...fields });
const groupRows = [
  { KZH: 'G', KZM: '专业必修', YQXF: 10, WCXF: 0 },
  { KZH: 'H', KZM: '公共必修', YQXF: 2, WCXF: 0 },
];
const matrix = [];
for (const [label, grades, linked, substituteLinked] of [
  ['同课程号', [grade('ENG201')], true, true],
  ['不同号且同名唯一', [grade('ENG101')], true, true],
  ['同名多条不同号', [grade('ENG301', 80), grade('ENG101')], false, true],
  ['成绩无课程号', [grade('')], true, true],
]) {
  for (const raw of ['已修', '未修', '']) {
    for (const substitute of [false, true]) {
      const hasGrade = substitute ? substituteLinked : linked;
      matrix.push({
        title: [label, raw || '无状态', substitute ? '有替代' : '无替代'].join(' · '),
        plan: [course('ENG201', { XDZTDM_DISPLAY: raw, ...(substitute ? { RDKCH: 'ENG101' } : {}) })],
        grades,
        // 「未修」文字只说明尚未完成：有成绩按成绩（与 v1 一致）
        expected: [['ENG201', raw === '已修' || hasGrade ? '已修' : '未修', hasGrade ? '90' : '']],
      });
    }
  }
}
const slot = (code, fields = {}) => ({ KCH: code, JXBID: code && `CLASS-${code}`, KCM: name, SKXQ: 1, KSJC: 1, JSJC: 2, SKZC: '11', ...fields });
for (const [title, plan, slots, expected] of [
  ['课表只命中课程号', [course('ENG201')], [slot('ENG201', { KCM: '专业英语（上）' })], [['ENG201', '未修', '']]],
  ['课表只选两门同名课中的一门', [course('ENG101', { SFXK: '1' }), course('ENG201', { SFXK: '0' })],
    [slot('ENG101')], [['ENG101', '在修', ''], ['ENG201', '未修', '']]],
  ['同名唯一但两侧课程号不同', [course('ENG201')], [slot('ENG101')], [['ENG201', '在修', '']]],
  ['课表无课程号且同名唯一', [course('ENG201')], [slot('')], [['ENG201', '在修', '']]],
  ['方案无课程号且同名唯一', [course('')], [slot('ENG101')], [['', '在修', '']]],
  ['课表无课程号且方案课同名', [course('ENG101'), course('ENG201')], [slot('')], [['ENG101', '未修', ''], ['ENG201', '未修', '']]],
  ['方案无课程号且课表两门同名', [course('')], [slot('ENG101'), slot('ENG201')], [['', '未修', '']]],
  ['方案无课程号且同一门课有两个时段', [course('')], [slot('ENG101'), slot('ENG101', { SKXQ: 2 })], [['', '在修', '']]],
  ['方案标记已选且课表无对应时段', [course('ENG201', { SFXK: '1' })], [], [['ENG201', '在修', '']]],
]) matrix.push({ title: 'R15-2 · ' + title, plan, slots, grades: [], expected });
for (const [field, flag, status] of [
  ['SFTG', '1', '已修'], ['SFTG', '否', '在修'], ['SFTG', '0', '在修'],
  ['SFWC', '是', '已修'], ['SFWC', '0', '在修'], ['SFXD', '1', '已修'], ['SFXD', '否', '在修'],
  ['XDZTDM', '1', '已修'], ['XDZTDM', '0', '在修'],
]) matrix.push({ title: `R15-4 · ${field}=${flag} · 无成绩、方案已选`,
  plan: [course('ENG201', { [field]: flag, SFXK: '1' })], grades: [], expected: [['ENG201', status, '']] });
const examples = [
  {
    title: '审查复现：同名专业英语分属两组，未修筛选仍显示 ENG201',
    plan: [course('ENG101', { KZH: 'H', KZM: '公共必修' }), course('ENG201', { XDZT: '未修' })],
    grades: [grade('ENG101')],
    expected: [['ENG101', '已修', '90'], ['ENG201', '未修', '']],
    otherEarned: 2,
  },
  {
    title: '同名方案记录只有一个已知课程号，成绩无号时按 v1 按名称补齐',
    plan: [course(''), course('ENG201')],
    grades: [grade('')],
    expected: [['', '已修', '90'], ['ENG201', '已修', '90']],
  },
  {
    title: '方案无课程号，仅有一门同名课程',
    plan: [course('')],
    grades: [grade('ENG101')],
    expected: [['', '已修', '90']],
  },
  {
    title: '无同名不同号时，恢复 v1 按课名补成绩',
    plan: [course('ENG201', { TDKCH: 'ENG101' }), course('ENG101', { KCM: '学术英语' })],
    grades: [grade('ENG101')],
    expected: [['ENG201', '已修', '90'], ['ENG101', '未修', '']],
  },
  {
    title: '不同课名的替代号保留在方案中，成绩仍按 v1 按课名补齐',
    plan: [course(''), course('ENG201', { KCM: '学术英语', TDKCH: 'ENG101', TDKCH_DISPLAY: '专业英语' }),
      course('ENG301', { KCM: '英语写作', RDKCH: 'ENG101' })],
    grades: [grade('ENG101')],
    expected: [['', '已修', '90'], ['ENG201', '未修', ''], ['ENG301', '未修', '']],
  },
  {
    title: '教务标未修但课程自己的成绩字段及格：按成绩为已修（与 v1 一致）',
    plan: [course('ENG201', { XDZTDM: '02', XDZT: '未修', CJ: '90', SFXK: '1' })],
    grades: [grade('ENG201')],
    expected: [['ENG201', '已修', '90']],
  },
  {
    title: '教务标已修时保留匹配到的低分成绩',
    plan: [course('ENG201', { XDZTDM_DISPLAY: '已修' })],
    grades: [grade('ENG201', 45)],
    expected: [['ENG201', '已修', '45']],
  },
  {
    title: 'R16-2 · 教务明确写未通过时保留状态',
    plan: [course('ENG201', { SFTG_DISPLAY: '未通过', SFXK: '1' })],
    grades: [],
    expected: [['ENG201', '未通过', '']],
  },
  {
    title: 'R16-2 · 否定标记且成绩字段为未出分时，沿用 v1 成绩判定',
    plan: [course('ENG201', { SFWC: false, CJ: '未出分', SFXK: '1' })],
    grades: [],
    expected: [['ENG201', '未通过', '未出分']],
  },
  {
    title: 'R16-2 · 是否完成的否定显示文字仍按选课判定',
    plan: [course('ENG201', { SFWC: 0, SFWC_DISPLAY: '未完成', SFXK: 1 })],
    grades: [],
    expected: [['ENG201', '在修', '']],
  },
  {
    title: 'R16-2 · 否定通过标记优先于后续完成标记',
    plan: [course('ENG201', { SFTG: 0, SFWC: 1 })],
    grades: [],
    expected: [['ENG201', '未修', '']],
  },
  {
    title: 'R16-2 · 未选的课程只有否定标记时仍为未修',
    plan: [course('ENG201', { SFXD_DISPLAY: '否' })],
    grades: [],
    expected: [['ENG201', '未修', '']],
  },
  {
    title: '课程号更新且成绩有同一旧号的两次修读时，沿用 v1 第一条同名成绩',
    plan: [course('ENG201')],
    grades: [grade('ENG101', 55), grade('ENG101', 90)],
    expected: [['ENG201', '未通过', '55']],
  },
];

const statusMatrix = [];
const sharedClass = slot('', { JXBID: 'CLASS-A' });
const gradeCases = [
  ['无成绩', [], ''],
  ['及格', [grade('ENG201', 85)], '85'],
  ['不及格', [grade('ENG201', 55)], '55'],
  ['只有绩点', [{ ...grade('ENG201', ''), XFJD: 3.3 }], ''],
];
const enrollmentCases = [
  ['SFXK=1', { SFXK: 1 }, [], true],
  ['课表课程号命中', {}, [slot('ENG201')], true],
  ['同教学班两个时段', {}, [sharedClass, { ...sharedClass, SKXQ: 2 }], true],
  ['同名不同教学班', {}, [sharedClass, { ...sharedClass, SKXQ: 2, JXBID: 'CLASS-B' }], true],
  ['无选课依据', {}, [], false],
];
const byGrade = [null, '已修', '未通过', null];
for (const [label, fields, statuses] of [
  ['无状态', {}, byGrade],
  ['XDZT 已修', { XDZT_DISPLAY: '已修' }, Array(4).fill('已修')],
  ['XDZT 未修', { XDZT_DISPLAY: '未修' }, byGrade], // 与 v1 一致：按成绩，本学期已选为在修
  ['XDZT 在修', { XDZT_DISPLAY: '在修' }, Array(4).fill('在修')],
  ['SFTG=1', { SFTG: 1 }, Array(4).fill('已修')],
  ['SFTG=0', { SFTG: 0 }, byGrade],
  ['SFWC=0', { SFWC: 0 }, byGrade],
]) {
  for (const [index, [gradeLabel, grades, score]] of gradeCases.entries()) {
    for (const [enrollment, selection, slots, selected] of enrollmentCases) {
      const status = statuses[index] ?? (selected ? '在修' : '未修');
      statusMatrix.push({
        title: `R16 · ${label} × ${gradeLabel} × ${enrollment}`,
        plan: [course('ENG201', { ...fields, ...selection })],
        grades, slots,
        expected: [['ENG201', status, score]],
      });
    }
  }
}
module.exports = { matrix, examples, groupRows, statusMatrix };
