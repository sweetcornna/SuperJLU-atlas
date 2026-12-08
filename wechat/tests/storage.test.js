const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
const store = require('../miniprogram/services/store');

test('R4: writing a real snapshot never leaves a plaintext business key', async () => {
  const { legacy, writes } = await boot('real');
  await store.write('real', { grades: [{ name: '合成课程' }] });
  assert.equal(legacy.has('superjlu.cache.real'), false);
  assert.ok(writes.length > 0 && writes.every(write => write.encrypt === true));
  assert.deepEqual(await store.read('real'), { grades: [{ name: '合成课程' }] });
});

test('R4: startup migrates every prefix key, including false and multibyte data across shards', async () => {
  const snapshot = { courses: [], transcript: '课📚"\\'.repeat(160000) };
  const { app, storage, legacy, encrypted, writes } = await boot('real', { seed: {
    'superjlu.cache.real': snapshot, 'superjlu.consent': false, 'superjlu.other': 0, unrelated: 'keep'
  } });
  assert.deepEqual(app.globalData.snapshot, snapshot);
  assert.equal(await storage.get('consent'), false);
  assert.equal(await storage.get('other'), 0);
  assert.deepEqual([...legacy], [['unrelated', 'keep']]);
  const entry = encrypted.get('superjlu.enc.index').entries['superjlu.cache.real'];
  assert.ok(entry.parts > 1);
  const writesAtRestart = writes.length;
  await app.onLaunch();
  assert.deepEqual(app.globalData.snapshot, snapshot);
  assert.equal(writes.length, writesAtRestart);
  await store.clear();
  assert.equal(await storage.get('cache.real'), undefined);
  assert.equal([...encrypted.keys()].some(k=>k.startsWith('superjlu.enc.'+entry.id+'.')), false);
});

test('R4: failed shard migration keeps plaintext until the next successful startup', async () => {
  const snapshot = { transcript: '📚'.repeat(370000) };
  let setStorage, writes = 0;
  const { app, legacy } = await boot(null, {
    seed: { 'superjlu.cache.real': snapshot },
    beforeLaunch() {
      setStorage = wx.setStorage;
      wx.setStorage = options => ++writes === 2
        ? options.fail({errMsg:'simulated write failure'})
        : setStorage(options);
    }
  });
  assert.match(app.startupError.message, /simulated write failure/);
  assert.deepEqual(legacy.get('superjlu.cache.real'), snapshot);
  wx.setStorage = setStorage;
  await app.onLaunch();
  assert.equal(legacy.has('superjlu.cache.real'), false);
  assert.deepEqual(await store.read('real'), snapshot);
});

test('R4: an interrupted removal is idempotent and a full replacement never drops the previous account', async () => {
  const snapshot = { transcript: '课'.repeat(1350000) };
  let removeStorage;
  const { app, legacy, storage } = await boot(null, {
    seed: { 'superjlu.cache.real': snapshot },
    beforeLaunch() {
      removeStorage = wx.removeStorage;
      wx.removeStorage = ({ fail }) => fail({errMsg:'simulated removal failure'});
    }
  });
  assert.match(app.startupError.message, /simulated removal failure/);
  assert.deepEqual(legacy.get('superjlu.cache.real'), snapshot);
  wx.removeStorage = removeStorage;
  await app.onLaunch();
  await storage.set('selection.real',{old:true});
  await assert.rejects(app.importSnapshot(snapshot), /空间不足/);
  assert.deepEqual(await store.read('real'), snapshot);
  assert.deepEqual(await storage.get('selection.real'), {old:true});
  assert.equal(legacy.has('superjlu.cache.real'),false);
});

test('R4: unsupported base libraries cannot write any business records', async () => {
  const { app, legacy, encrypted } = await boot('real', {beforeLaunch(){wx.canIUse=()=>false;}});
  await assert.rejects(store.write('real', {courses:[]}), /2\.21\.3/);
  assert.match(app.startupError.message, /2\.21\.3/);
  assert.equal(legacy.get('superjlu.mode'),'real');
  assert.equal(encrypted.size,0);
});
