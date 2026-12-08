// 测试用最小客户端：路径前缀模式 + 按逻辑主机分罐的 cookie jar + 手动跟随重定向（≤8 跳）。
import http from 'node:http';

export interface Resp { status: number; url: string; headers: http.IncomingHttpHeaders; body: Buffer; text: string; setCookies: string[] }
export class Client {
  jar = new Map<string, Map<string, string>>();
  base: string; extra: Record<string, string>;
  constructor(base: string, extra: Record<string, string> = {}) { this.base = base; this.extra = extra; }
  cookie(host: string, name: string) { return this.jar.get(host)?.get(name); }
  raw(method: string, url: string, body?: string, headers: Record<string, string> = {}): Promise<Resp> {
    const u = new URL(url);
    const jar = this.jar.get(u.hostname) ?? new Map();
    const target = new URL(`${this.base}/${u.host}${u.pathname}${u.search}`);
    return new Promise((res, rej) => {
      const req = http.request({ host: target.hostname, port: target.port, path: `/${u.host}${u.pathname}${u.search}`, method, agent: false,
        headers: { ...this.extra, ...headers, ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(body !== undefined ? { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) } : {}) } }, r => {
        const chunks: Buffer[] = []; r.on('data', c => chunks.push(c)); r.on('end', () => {
          const sc = ([] as string[]).concat(r.headers['set-cookie'] ?? []);
          for (const c of sc) { const [nv] = c.split(';'); const i = nv!.indexOf('='); const n = nv!.slice(0, i).trim(), v = nv!.slice(i + 1).trim(); if (/Max-Age=0/i.test(c)) jar.delete(n); else jar.set(n, v); }
          this.jar.set(u.hostname, jar);
          const b = Buffer.concat(chunks);
          res({ status: r.statusCode!, url, headers: r.headers, body: b, text: b.toString('utf8'), setCookies: sc });
        });
      });
      req.on('error', rej);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }
  async go(method: string, url: string, body?: string, headers: Record<string, string> = {}): Promise<Resp & { hops: number }> {
    let r = await this.raw(method, url, body, headers); let hops = 0;
    while ([301, 302, 303, 307, 308].includes(r.status) && hops < 8) { hops++; r = await this.raw('GET', new URL(String(r.headers.location), r.url).toString()); }
    return { ...r, hops };
  }
}
export const form = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
