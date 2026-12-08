const prefix = 'superjlu.';
const encrypted = prefix + 'enc.';
const indexKey = encrypted + 'index';
const keyLimit = 700000;
const totalLimit = 7100000;

function call(method, options = {}) {
  return new Promise((resolve, reject) => wx[method]({
    ...options, success: resolve, fail: error => reject(new Error(error.errMsg))
  }));
}

// Measure the JSON representation sent to storage, including escapes and UTF-8.
function split(value) {
  const json = JSON.stringify(value);
  let start = 0, size = 2;
  const pieces = [];
  for (let i = 0; i < json.length;) {
    const code = json.codePointAt(i);
    const bytes = code === 34 || code === 92 ? 2 : code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    if (size + bytes > keyLimit) {
      pieces.push({ data: json.slice(start, i), bytes: size });
      start = i;
      size = 2;
    }
    size += bytes;
    i += code > 65535 ? 2 : 1;
  }
  pieces.push({ data: json.slice(start), bytes: size });
  return pieces;
}

const shard = (entry, i) => encrypted + entry.id + '.' + i;
const read = key => call('getStorage', { key, encrypt: true }).then(result => result.data);
const write = (key, data) => call('setStorage', { key, data, encrypt: true });
const remove = key => call('removeStorage', { key });
let index, shards, ready, tail = Promise.resolve();

async function collect() {
  const live = new Set();
  for (const entry of Object.values(index.entries)) {
    for (let i = 0; i < entry.parts; i++) live.add(shard(entry, i));
  }
  await Promise.all([...shards].filter(key => !live.has(key)).map(async key => {
    await remove(key);
    shards.delete(key);
  }));
}

async function commit(changes) {
  const entries = { ...index.entries };
  const revision = index.revision + 1;
  const pending = [];
  for (const [name, value] of Object.entries(changes)) {
    const key = prefix + name;
    if (value === undefined) {
      delete entries[key];
      continue;
    }
    const parts = split(value);
    const entry = { id: revision + '.' + pending.length, parts: parts.length, bytes: 0 };
    for (const [i, part] of parts.entries()) {
      entry.bytes += part.bytes;
      pending.push({ key: shard(entry, i), ...part });
    }
    entries[key] = entry;
  }
  const next = { revision, entries };
  const [manifest, ...overflow] = split(next);
  const used = Object.values(index.entries).reduce((n, entry) => n + entry.bytes, 0);
  const incoming = pending.reduce((n, part) => n + part.bytes, 0);
  if (overflow.length || used + incoming + Math.max(manifest.bytes, split(index)[0].bytes) > totalLimit) {
    throw new Error('微信加密缓存空间不足');
  }
  // Publish only after every shard has been stored. The old index survives a failed write.
  for (const { key, data } of pending) {
    await write(key, data);
    shards.add(key);
  }
  await write(indexKey, next);
  index = next;
}

async function open() {
  if (!wx.canIUse('setStorage.object.encrypt') || !wx.canIUse('getStorage.object.encrypt')) {
    throw new Error('请更新微信至支持基础库 2.21.3 的版本，才能使用加密缓存');
  }
  const { keys } = await call('getStorageInfo');
  index = keys.includes(indexKey) ? await read(indexKey) : { revision: 0, entries: {} };
  shards = new Set(keys.filter(key => key.startsWith(encrypted) && key !== indexKey));
  await collect();
  for (const key of keys.filter(key => key.startsWith(prefix) && !key.startsWith(encrypted))) {
    if (!Object.prototype.hasOwnProperty.call(index.entries, key)) {
      const { data } = await call('getStorage', { key, encrypt: false });
      await commit({ [key.slice(prefix.length)]: data });
    }
    await remove(key);
  }
}

function init() {
  ready = tail.then(open);
  tail = ready.catch(() => {});
  return ready;
}

function queue(operation) {
  const done = tail.then(() => ready).then(operation);
  tail = done.catch(() => {});
  return done;
}

function get(name) {
  return queue(async () => {
    const entry = index.entries[prefix + name];
    if (!entry) return undefined;
    const parts = await Promise.all(Array.from({ length: entry.parts }, (_, i) => read(shard(entry, i))));
    return JSON.parse(parts.join(''));
  });
}

function change(changes, deleting = false) {
  return queue(async () => {
    await collect();
    await commit(changes);
    // Explicit deletion waits for the obsolete shards to be removed.
    if (deleting) await collect();
    else await collect().catch(() => {}); // Any remaining shards are still encrypted and reclaimed on next open.
  });
}

const has = name => queue(() => Object.prototype.hasOwnProperty.call(index.entries, prefix + name));
module.exports = { init, get, has, change, set: (name, value) => change({ [name]: value }, value === undefined) };
