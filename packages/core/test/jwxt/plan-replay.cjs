const replay = require('../../../../tests/fixtures/replay/replay.json');
const recorded = Object.assign({}, ...Object.values(replay).map(({ datas }) => datas));
const parentRows = recorded.kzcx.rows;
const flatRows = parentRows.map(({ KZH, KZM, YQXF, WCXF }) => KZH === 'G2'
  ? { KZH, KZM: '学业完成接口的劳动教育', YQXF, WCXF: 1 }
  : { KZH, KZM, YQXF, WCXF }).reverse();
module.exports = { recorded, parentRows, flatRows };
