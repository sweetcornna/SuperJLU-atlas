// atlas-core 的 Node 假宿主：按 packages/core/src/host.ts 的 HostBridge 实现。
// http.request 用 node:http 直连模拟器（路径前缀模式），不跟随重定向、不存 Cookie、保留重复 Set-Cookie 与原始顺序。
import http from 'node:http';
import { createHash } from 'node:crypto';

const SCHOOL = /(^|\.)(jlu\.edu\.cn|github\.com|jdyy\.cn|jdey\.com\.cn|zrlyyy\.com)$/;

export function createFakeHost({ simBase, gray = {}, platform = 'headless', log = [] } = {}) {
  const store = new Map(), prefs = new Map(), listeners = new Set();
  const counters = { requests: 0, ms: 0 };
  const sim = new URL(simBase);
  const clone = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  const host = {
    counters, log,
    async info() {
      return { platform, osVersion: process.platform, appVersion: '0.0.0-bench', build: 'bench', locale: 'zh-CN', colorScheme: 'light', reduceMotion: true,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, capabilities: [], debug: true };
    },
    http: {
      request(req) {
        return new Promise((resolve, reject) => {
          const u = new URL(req.url);
          // 核心若已按 simulatorBase 改写则原样请求；否则把学校主机映射到模拟器前缀
          const direct = u.host === sim.host;
          if (!direct && !SCHOOL.test(u.hostname)) return reject({ code: 'denied', message: '不在白名单：' + u.hostname });
          const path = direct ? u.pathname + u.search : `/${u.host}${u.pathname}${u.search}`;
          const body = req.body ? Buffer.from(req.body, 'base64') : null;
          const headers = {};
          for (const [k, v] of req.headers) { const lk = k.toLowerCase(); if (lk === 'cookie' && headers[lk]) headers[lk] += '; ' + v; else headers[lk] = v; }
          if (body) headers['content-length'] = String(body.length);
          const t0 = performance.now();
          const r = http.request({ host: sim.hostname, port: sim.port, method: req.method, path, headers, agent: false }, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
              const raw = res.rawHeaders, hs = [];
              for (let i = 0; i < raw.length; i += 2) hs.push([raw[i].toLowerCase(), raw[i + 1]]);
              const totalMs = performance.now() - t0;
              counters.requests++; counters.ms += totalMs;
              resolve({ status: res.statusCode, headers: hs, body: Buffer.concat(chunks).toString('base64'), url: req.url, timing: { totalMs, reused: false } });
            });
          });
          r.setTimeout(req.timeoutMs ?? 25_000, () => r.destroy(Object.assign(new Error('timeout'), { code: 'timeout' })));
          r.on('error', e => reject({ code: e.code === 'timeout' ? 'timeout' : 'network', message: e.message }));
          if (body) r.write(body);
          r.end();
        });
      },
    },
    store: {
      async get(n) { return store.has(n) ? clone(store.get(n)) : null; },
      async set(n, v) { if (!/^[a-z0-9_-]{1,64}$/.test(n)) throw { code: 'denied', message: 'bad name' }; store.set(n, clone(v)); },
      async delete(n) { store.delete(n); },
      async list() { return [...store.keys()]; },
    },
    prefs: { async get(n) { return prefs.has(n) ? clone(prefs.get(n)) : null; }, async set(n, v) { prefs.set(n, clone(v)); } },
    image: {
      async decodeGray(b64) {
        const key = createHash('sha1').update(Buffer.from(b64, 'base64')).digest('hex');
        const g = gray[key];
        if (!g) throw { code: 'unsupported', message: '假宿主只认识 tests/fixtures/captcha_solve 中的样本' };
        return g;
      },
    },
    open: { async url(u) { log.push(['open', u]); } },
    file: { async save(f) { log.push(['save', f.name, f.data.length]); return 'saved'; } },
    clipboard: { async write(t) { log.push(['clip', t.length]); }, async clear() {} },
    notify: { async permission() { return 'granted'; }, async schedule(l) { log.push(['schedule', l.length]); }, async show() {} },
    widget: { async publish(s) { log.push(['widget', s.sessions?.length ?? 0]); } },
    ui: { async setChrome() {}, async ready() { log.push(['ready', performance.now()]); } },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(e) { for (const f of listeners) f(e); },
  };
  return host;
}
