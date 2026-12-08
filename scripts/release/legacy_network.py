"""Keep legacy integration tests off the live campus services."""

import os
import sys


def block_campus_network():
    os.environ["no_proxy"] = "*"
    os.environ["NO_PROXY"] = "*"
    sys.addaudithook(_no_campus_socket)


def _no_campus_socket(event, args):
    if event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyname_ex"):
        host = args[0]
    elif event == "socket.connect" and isinstance(args[1], tuple):
        host = args[1][0]
    else:
        return
    if isinstance(host, bytes):
        host = host.decode("ascii")
    if isinstance(host, str):
        name = host.lower().strip(".")
        if name in ("jlu.edu.cn", "jdyy.cn") or name.endswith((".jlu.edu.cn", ".jdyy.cn")):
            raise RuntimeError(f"测试尝试访问真实校园服务：{name}")
