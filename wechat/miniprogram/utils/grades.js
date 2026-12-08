const { makeGrades, computeGrades } = require('../vendor/core');

function fromV1(rows) {
  if (!rows.length || typeof rows[0].scoreText === 'string') return rows;
  const grades = makeGrades(rows.map(row => ({
    name: row.name, credit: row.credit, scoreText: row.score, term: row.term || '',
    nature: row.nature, code: row.code, category: row.category, retake: row.retake,
    reportedPoint: row.jw_point ?? (row.point_source === 'reported' ? row.point : null)
  })));
  return grades.map((grade, i) => rows[i].key ? { ...grade, oldKey: rows[i].key } : grade);
}

function selection(grades, saved) {
  const values = saved?.values || saved || {};
  return Object.fromEntries(grades.map(grade => {
    const key = saved?.values ? grade.key : grade.oldKey || grade.key;
    return [grade.key, values[key] ?? grade.builtin.comprehensive];
  }));
}

function calculate(grades, selected, rules, prefs) {
  const cohort = prefs.cohort;
  const rule = rules.effective(prefs.gpaRule, cohort);
  const scheme = { id: 'selection', base: null, overrides: selected };
  const totals = computeGrades(grades, scheme, rule, rules, cohort);
  const warnings = [...totals.warnings];
  const newRule = rules.info.find(info => info.id === 'jlu-new');
  if (prefs.gpaRule === 'jlu-new' && rule !== 'jlu-new') warnings.push(newRule.summary);
  if (rule === 'jlu-new' && !newRule.verified) warnings.push('新版规则尚未核实。');
  return {
    rule, count: totals.courses, credits: totals.credits,
    average: totals.weightedScore === null ? '—' : totals.weightedScore.toFixed(2),
    gpa: totals.gpa === null ? '—' : totals.gpa.toFixed(3),
    note: warnings.join(' ')
  };
}

module.exports = { fromV1, selection, calculate };
