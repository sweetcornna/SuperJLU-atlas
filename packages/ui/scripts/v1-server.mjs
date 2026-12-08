// 启动 v1（Python）界面用于对照截图/复现：只连本机。
// 安全措施（缺一不可）：HOME/XDG_CONFIG_HOME 指向临时目录、JLU_TOOLKIT_NO_KEYRING=1 且屏蔽 keyring 模块（不碰系统钥匙串）、
// socket.connect/getaddrinfo 只放行回环地址、HTTP(S)_PROXY 指向黑洞端口；uv 以 --frozen --offline 运行，事后校验 uv.lock 未变。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..');

const PY = String.raw`
import os, sys, socket
sys.modules['keyring'] = None
LOOP = ('127.0.0.1', '::1', 'localhost')
_connect = socket.socket.connect
_connect_ex = socket.socket.connect_ex
def _ok(addr):
    return not isinstance(addr, tuple) or addr[0] in LOOP
def connect(self, addr):
    if not _ok(addr): raise OSError('v1 截图环境禁止外连: %r' % (addr,))
    return _connect(self, addr)
def connect_ex(self, addr):
    if not _ok(addr): return 111
    return _connect_ex(self, addr)
socket.socket.connect = connect
socket.socket.connect_ex = connect_ex
_gai = socket.getaddrinfo
def getaddrinfo(host, *a, **k):
    if host not in (None,) + LOOP: raise socket.gaierror('v1 截图环境禁止解析: %r' % (host,))
    return _gai(host, *a, **k)
socket.getaddrinfo = getaddrinfo
from pathlib import Path
from http.server import ThreadingHTTPServer
from jlu_toolkit import ui, jwxt
home = Path(os.environ['HOME']).resolve()
assert str(jwxt.config_dir().resolve()).startswith(str(home)), '配置目录不在临时 HOME 下，拒绝启动'
root = Path(os.environ['SJ_V1_ROOT']); root.mkdir(parents=True, exist_ok=True)
if os.environ.get('SJ_V1_SEED') == '1': ui.seed_demo(root)
handler = ui.make_handler(ui.Store(root))
httpd = ThreadingHTTPServer(('127.0.0.1', 0), handler)
print('URL ' + ui.launch_url('http://127.0.0.1:%d/' % httpd.server_address[1], handler.auth_token), flush=True)
print('CONFIG ' + str(jwxt.config_dir()), flush=True)
httpd.serve_forever()
`;

function realUvDirs() {
  const q = a => spawnSync('uv', a, { encoding: 'utf8' }).stdout.trim();
  return { UV_CACHE_DIR: q(['cache', 'dir']), UV_PYTHON_INSTALL_DIR: q(['python', 'dir']) };
}

/** 启动一个 v1 实例；home 必须是临时目录。seed=true 时写入 v1 自带演示数据。 */
export async function startV1({ home, name = 'v1', seed = true }) {
  if (!home || home.startsWith(homedir() + '/.config') || home === homedir()) throw new Error('v1 HOME 必须是临时目录');
  const root = join(home, 'data-' + name);
  mkdirSync(join(home, '.config'), { recursive: true });
  const env = {
    PATH: process.env.PATH, LANG: 'zh_CN.UTF-8', TZ: 'Asia/Shanghai',
    HOME: home, XDG_CONFIG_HOME: join(home, '.config'), JLU_TOOLKIT_NO_KEYRING: '1',
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost',
    http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', no_proxy: '127.0.0.1,localhost',
    SJ_V1_ROOT: root, SJ_V1_SEED: seed ? '1' : '0', PYTHONDONTWRITEBYTECODE: '1', ...realUvDirs(),
  };
  const child = spawn('uv', ['run', '--frozen', '--offline', 'python', '-c', PY], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  const url = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('v1 启动超时\n' + log)), 60_000);
    child.stdout.on('data', d => { log += d; const m = /URL (\S+)/.exec(log); if (m) { clearTimeout(t); resolve(m[1]); } });
    child.stderr.on('data', d => { log += d; });
    child.on('exit', c => { clearTimeout(t); reject(new Error('v1 进程退出 ' + c + '\n' + log)); });
  });
  return { url, root, log: () => log, close: () => new Promise(r => { child.once('exit', r); child.kill('SIGTERM'); }) };
}

/** 截图/复现结束后的自检：uv.lock 没变、真实 ~/.config/jlu-toolkit 没被创建或改动。 */
export function guardCheck(before) {
  const lock = spawnSync('git', ['diff', '--quiet', '--', 'uv.lock'], { cwd: REPO }).status === 0;
  const cfg = join(homedir(), '.config/jlu-toolkit');
  return { uvLockUnchanged: lock, realConfigExists: existsSync(cfg), realConfigExistedBefore: before };
}
export const realConfigExists = () => existsSync(join(homedir(), '.config/jlu-toolkit'));
