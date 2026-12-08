"""v1 测量隔离层：必须在导入 jlu_toolkit 之前 import。

- HOME / XDG_CONFIG_HOME 指向 SIM_HOME（scratchpad 临时目录），JLU_TOOLKIT_NO_KEYRING=1：不碰真实钥匙串与 ~/.config（bugs.md X2）。
- 清掉代理环境变量；SSL_CERT_FILE 指向模拟器自签 CA（只在本进程内设置，不影响 uv 自己）。
- socket.getaddrinfo：学校与外部站点一律解析到 127.0.0.1 的模拟器端口（443→HTTPS 端口，80→HTTP 端口）；
  其余任何非回环主机直接报错（fail closed），socket.connect 也拒绝非回环地址。绝不访问真实学校服务器。
"""
import json
import os
import socket
import sys
import urllib.request

CFG = {
    "http_port": int(os.environ["SIM_HTTP_PORT"]),
    "https_port": int(os.environ["SIM_HTTPS_PORT"]),
    "ca": os.environ["SIM_CA"],
    "home": os.environ["SIM_HOME"],
}
os.makedirs(CFG["home"], exist_ok=True)
os.environ["HOME"] = CFG["home"]
os.environ["XDG_CONFIG_HOME"] = os.path.join(CFG["home"], ".config")
os.environ["JLU_TOOLKIT_NO_KEYRING"] = "1"
for k in list(os.environ):
    if k.lower() in ("http_proxy", "https_proxy", "all_proxy", "no_proxy", "ftp_proxy"):
        del os.environ[k]
os.environ["NO_PROXY"] = "*"
os.environ["SSL_CERT_FILE"] = CFG["ca"]
os.environ.pop("SSL_CERT_DIR", None)

SIM_SUFFIXES = ("jlu.edu.cn", "github.com", "jdyy.cn", "jdey.com.cn", "zrlyyy.com")
LOOPBACK = ("127.0.0.1", "localhost", "::1")
BLOCKED: list = []
_orig_gai = socket.getaddrinfo
_orig_connect = socket.socket.connect


def _sim_host(host: str) -> bool:
    h = (host or "").lower().rstrip(".")
    return any(h == s or h.endswith("." + s) for s in SIM_SUFFIXES)


def getaddrinfo(host, port, *args, **kwargs):
    h = host.decode() if isinstance(host, bytes) else (host or "")
    if h in LOOPBACK:
        return _orig_gai(h, port, *args, **kwargs)
    if _sim_host(h):
        p = int(port or 443)
        target = CFG["https_port"] if p == 443 else CFG["http_port"] if p == 80 else p
        return _orig_gai("127.0.0.1", target, socket.AF_INET, *args[1:], **kwargs)
    BLOCKED.append(h)
    raise socket.gaierror(socket.EAI_NONAME, f"sim harness: 拒绝解析非模拟器主机 {h}")


def connect(self, address):
    if isinstance(address, tuple) and address and address[0] not in ("127.0.0.1", "::1", "localhost"):
        BLOCKED.append(str(address[0]))
        raise ConnectionRefusedError(f"sim harness: 拒绝连接非回环地址 {address[0]}")
    return _orig_connect(self, address)


socket.getaddrinfo = getaddrinfo
socket.socket.connect = connect
urllib.request.getproxies = lambda: {}

# 请求计数（每个 HTTP 请求 = 一次往返；每次 connect = 一条新连接），不含控制面 127.0.0.1
import http.client  # noqa: E402

COUNTS = {"requests": 0, "connections": 0}
_orig_putrequest = http.client.HTTPConnection.putrequest
_orig_hc_connect = http.client.HTTPConnection.connect


def _putrequest(self, method, url, *a, **k):
    if self.host not in LOOPBACK:
        COUNTS["requests"] += 1
    return _orig_putrequest(self, method, url, *a, **k)


def _hc_connect(self):
    if self.host not in LOOPBACK:
        COUNTS["connections"] += 1
    return _orig_hc_connect(self)


http.client.HTTPConnection.putrequest = _putrequest
http.client.HTTPConnection.connect = _hc_connect

_ctl = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def control(path: str, method: str = "GET", body: bytes | None = None):
    req = urllib.request.Request(f"http://127.0.0.1:{CFG['http_port']}/__sim/{path}", data=body, method=method)
    with _ctl.open(req, timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))


def assert_isolated():
    from jlu_toolkit import jwxt
    cd = str(jwxt.config_dir())
    assert cd.startswith(CFG["home"]), f"config_dir 未隔离：{cd}"
    return cd


def emit(obj) -> None:
    sys.stdout.write("RESULT " + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()
