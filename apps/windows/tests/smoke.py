"""Launch the real GUI and hidden WebView2 using only loopback fixtures."""
import base64
import ctypes
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import gzip
import json
from pathlib import Path
import subprocess
import sys
from threading import Barrier, BrokenBarrierError, Event, Thread
import time
import uuid

from keyring.backends.Windows import WinVaultKeyring

sys.stdout.reconfigure(encoding="utf-8")
exe, artifacts = (Path(p).resolve() for p in sys.argv[1:])
artifacts.mkdir(parents=True, exist_ok=True)
root = artifacts / ("SuperJLU.Atlas.SelfTest." + uuid.uuid4().hex)
(root / "legacy/data").mkdir(parents=True)
(root / "legacy/data/sample.txt").write_text("旧版内容", encoding="utf-8")
(root / "legacy/ui_token").write_text("synthetic obsolete token", encoding="ascii")
vector = json.loads((Path(__file__).parent / "vectors/jlut1.json").read_text())[0]
(root / "legacy/session.enc").write_bytes(bytes.fromhex(vector["jlu"]))
backend = WinVaultKeyring()
backend.persist = "session"

backend.set_password(root.name + ".Legacy", "storage-key", base64.b64encode(bytes.fromhex(vector["key"])).decode())


class Fake(BaseHTTPRequestHandler):
    parallel = Barrier(2)
    unwanted = []

    def finish_body(self, body=b""):
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Set-Cookie", "one=1; Path=/")
            self.send_header("Location", "/target")
            self.send_header("Set-Cookie", "two=2; Path=/")
            self.finish_body()
        elif self.path == "/gzip":
            self.send_response(200)
            self.send_header("Content-Encoding", "gzip")
            self.finish_body(gzip.compress(b"a" * 65536))
        elif self.path == "/gzip-over-default":
            self.send_response(200)
            self.send_header("Content-Encoding", "gzip")
            self.finish_body(gzip.compress(b"a" * (24 * 1024 * 1024 + 1)))
        elif self.path == "/brotli":
            # Brotli stream for {"ok":true,"fixture":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}
            self.send_response(200)
            self.send_header("Content-Encoding", "br")
            self.finish_body(bytes.fromhex("1b3700f82d126c9bc4db4f4843171c225f8bc8e1ed4db337bcd2e9abb4b51629a3ab9392cc525421b04bae281bac1343"))
        elif self.path == "/occupy-clipboard":
            if not user32.OpenClipboard(None):
                self.send_response(500)
                self.finish_body()
                return
            try:
                self.send_response(200)
                self.finish_body()
                Event().wait(.7)
            finally:
                user32.CloseClipboard()
        elif self.path == "/parallel":
            try:
                self.parallel.wait(timeout=3)
                self.send_response(200)
            except BrokenBarrierError:
                self.send_response(500)
            self.finish_body()
        elif self.path.endswith("-navigation"):
            # WebView2 may start a GET before the cancellation reply. The test
            # checks that the foreign document cannot replace the page or call native info.
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.finish_body(b"<script>window.chrome?.webview?.postMessage("
                             b"{id:'remote-probe',op:'info',args:[]})</script>")
        else:
            if self.path in ("/target", "/page-must-not-fetch"):
                type(self).unwanted.append(self.path)
            self.send_response(200)
            self.finish_body(self.headers.get("Cookie", "none").encode())

    do_HEAD = do_GET

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        self.send_response(200)
        self.finish_body(body)


user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.OpenClipboard.argtypes = [wintypes.HWND]
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.IsWindowVisible.argtypes = [wintypes.HWND]
visit_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumWindows.argtypes = [visit_type, wintypes.LPARAM]


def cancel_dialogs(app, stop, seen):
    @visit_type
    def visit(window, _):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(window, ctypes.byref(pid))
        name = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(window, name, len(name))
        if pid.value == app.pid and name.value == "#32770" and user32.IsWindowVisible(window):
            if window not in seen:
                seen.add(window)
                user32.PostMessageW(window, 0x0111, 2, 0)  # WM_COMMAND, IDCANCEL
        return True

    while not stop.wait(.05):
        user32.EnumWindows(visit, 0)


def read_result(file, process):
    until = time.monotonic() + 35
    while not file.exists() and process.poll() is None and time.monotonic() < until:
        Event().wait(.1)
    if not file.exists():
        detail = root / "error.txt"
        raise AssertionError(detail.read_text(encoding="utf-8") if detail.exists() else f"missing {file.name}")


try:
    with ThreadingHTTPServer(("127.0.0.1", 0), Fake) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        app = subprocess.Popen([exe, "--self-test", root, str(server.server_port)])
        stop = Event()
        seen = set()
        helper = Thread(target=cancel_dialogs, args=(app, stop, seen), daemon=True)
        try:
            read_result(root / "startup.log", app)
            print((root / "startup.log").read_text().strip(), flush=True)
            subprocess.run(["pwsh", "-NoProfile", "-File", str(Path(__file__).with_name("no_listener.ps1")),
                            "-AppPid", str(app.pid)], check=True)
            helper.start()
            read_result(root / "self-test.json", app)
            result = json.loads((root / "self-test.json").read_text(encoding="utf-8"))
            for test in result["results"]:
                print(f'{"PASS" if test["ok"] else "FAIL"} {test["name"]} {test["detail"]}', flush=True)
            png = (root / "testpage.png").read_bytes()
            assert png.startswith(b"\x89PNG\r\n\x1a\n") and len(png) > 1000
            assert not Fake.unwanted, Fake.unwanted
            assert len(seen) == 2, seen
            assert app.wait(timeout=10) == 0 and result["ok"]
        finally:
            stop.set()
            if helper.is_alive():
                helper.join()
            if app.poll() is None:
                app.kill()
                app.wait()
            server.shutdown()
finally:
    for service in (root.name, root.name + ".Legacy"):
        if backend.get_password(service, "storage-key") is not None:
            backend.delete_password(service, "storage-key")

cli = subprocess.run([exe, "--help"], text=True, encoding="utf-8", capture_output=True, timeout=30)
assert cli.returncode == 0 and not cli.stderr and "sync" in cli.stdout and "课表" in cli.stdout, cli
print("Production IIFE CLI help, UTF-8 and exit code passed")

commands = '\r\n'.join([
    '{"jsonrpc":"2.0","id":8,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"windows-ci","version":"1"}}}',
    '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    '{"jsonrpc":"2.0","id":9,"method":"tools/list"}',
    '{broken',
])
mcp = subprocess.run([exe, "mcp"], input=commands, text=True, encoding="utf-8",
                     capture_output=True, timeout=30)
assert mcp.returncode == 0 and not mcp.stderr, (mcp.returncode, mcp.stdout, mcp.stderr)
replies = {obj["id"]: obj for obj in map(json.loads, mcp.stdout.splitlines())}
assert replies[8]["result"]["serverInfo"]["name"] == "SuperJLU Atlas", replies
assert any(tool["name"] == "courses_today" for tool in replies[9]["result"]["tools"]), replies
assert replies[None]["error"]["code"] == -32700, replies
print("Production IIFE MCP initialization, tool list, parse error and EOF passed")
