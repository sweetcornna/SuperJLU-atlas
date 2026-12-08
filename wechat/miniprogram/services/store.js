const sample = require('../data/demo');
const storage = require('./storage');
const empty = () => ({ courses: [], grades: [], exams: [], calendar: {}, periods: {}, completion: null, updated: null });
const demo = () => JSON.parse(JSON.stringify(sample));
const realRecords = {
  'cache.real': undefined, 'monday.real': undefined, 'selection.real': undefined,
  'schemes.real': undefined, 'import.real': undefined, 'prefs.real': undefined
};
async function read(mode) {
  return mode === 'demo' ? demo() : await storage.get('cache.real') || empty();
}
const write = (mode, value) => storage.set('cache.' + mode, value);
const clear = () => storage.change(realRecords, true);
const replace = snapshot => storage.change({ ...realRecords, 'cache.real': snapshot, mode: 'real' });
module.exports = { demo, read, write, clear, empty, replace };
