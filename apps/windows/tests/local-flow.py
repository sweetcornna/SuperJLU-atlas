"""R3W-1/2/4/11: isolated v1 Credential Manager, real Atlas core, restart and CLI."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import base64
from contextlib import contextmanager
import ctypes
from concurrent.futures import ThreadPoolExecutor
from ctypes import wintypes
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic
from uuid import uuid4

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from keyring import set_keyring
from keyring.backends.Windows import WinVaultKeyring
import psutil

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from jlu_toolkit import core, jwxt, oa_subscribe, secure_store, ui


class LegacyVault(WinVaultKeyring):
    def __init__(self, target):
        self.target = target
        self.persist = "session"

    def get_password(self, service, username):
        assert service == secure_store.SERVICE
        return super().get_password(self.target, username)

    def set_password(self, service, username, password):
        assert service == secure_store.SERVICE
        super().set_password(self.target, username, password)


def hashes(directory):
    return {file.relative_to(directory).as_posix(): sha256(file.read_bytes()).hexdigest()
            for file in directory.rglob("*") if file.is_file()}


def wait_for(process, predicate, detail):
    deadline = monotonic() + 30
    while not predicate():
        if process.poll() is not None or monotonic() >= deadline:
            raise AssertionError(detail)
        Event().wait(.05)


@contextmanager
def held_file(path, share):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                                  ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.CreateFileW(str(path), 0x80000000, share, None, 3, 0, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield
    finally:
        kernel.CloseHandle(handle)


def generate_legacy():
    legacy = jwxt.config_dir()
    data = ui.data_dir()
    now = datetime.now(timezone(timedelta(hours=8)))
    monday = now.date() - timedelta(days=now.weekday())
    term = "2026-2027-1"
    jwxt.export_courses_csv([core.Course("迁移教务课程", "示例教师", "合成教室", 1, 1, 2, [1, 2, 3])],
                            str(data / "schedule.csv"))
    jwxt.export_grades_csv([core.Grade("迁移成绩", 3, "88", term, 3.8, "必修")],
                           str(data / "grades.csv"))
    store = ui.Store(data)
    store._write_json("schedule_meta.json", {"term": term})
    store._write_json("calendar.json", {"term": term, "first_monday": str(monday), "total_weeks": 20})
    store._write_json("periods.json", core.PERIODS)
    store.overlay_action({"action": "add", "course": {
        "name": "迁移个人修改", "weekday": 2, "start": 3, "end": 4, "weeks": [1, 2], "location": "合成教室",
    }})
    oa_subscribe.add_rule("迁移离线订阅", root=data)
    account = jwxt.save_credentials("2026123456", "synthetic-migration-value")
    assert account == legacy / "credentials.enc" and account.read_bytes().startswith(b"JLUT1")
    return legacy


def read_record(file, key, name):
    data = file.read_bytes()
    if data.startswith(b"SJW1"):
        name += ":" + base64.b64encode(data[:17]).decode("ascii")
        data = data[17:]
    assert data.startswith(b"JLUT1"), file
    return json.loads(AESGCM(key).decrypt(data[5:17], data[17:], f"jlu-toolkit:{name}".encode()))


def write_record(file, key, name, value):
    nonce = os.urandom(12)
    payload = json.dumps(value, ensure_ascii=False).encode()
    file.write_bytes(b"JLUT1" + nonce + AESGCM(key).encrypt(nonce, payload, f"jlu-toolkit:{name}".encode()))


def run(exe, base, backend):
    config = base / "xdg"
    root = base / ("SuperJLU.Atlas.Local." + uuid4().hex)
    root.mkdir()
    os.environ["XDG_CONFIG_HOME"] = str(config)
    set_keyring(LegacyVault(root.name + ".Legacy"))

    def gui(mode):
        return subprocess.Popen([exe, "--local-test", root, mode])

    def wait_webview():
        profile = os.path.normcase(os.path.realpath(root / "webview2"))
        browsers = []
        for item in psutil.process_iter(["name", "cmdline"]):
            if item.info["name"] != "msedgewebview2.exe":
                continue
            paths = [arg.split("=", 1)[1] for arg in (item.info["cmdline"] or ())
                     if arg.startswith("--user-data-dir=")]
            if any(os.path.normcase(os.path.realpath(path)) == profile for path in paths):
                browsers.append(item)
        _, remaining = psutil.wait_procs(browsers, timeout=10)
        assert not remaining, "Test WebView2 processes did not exit"

    def finish(app, timeout=40):
        exit_code = app.wait(timeout=timeout)
        wait_webview()
        assert exit_code == 0, (
            (root / "self-test.json").read_text(encoding="utf-8") if (root / "self-test.json").exists()
            else (root / "error.txt").read_text(encoding="utf-8") if (root / "error.txt").exists() else None
        )
        return json.loads((root / "self-test.json").read_text(encoding="utf-8"))["results"]

    def readonly_mcp(label, rules):
        tool = "oa_new_matches"
        messages = [
            {"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25",
                "clientInfo": {"name": "windows-cli-test", "version": "1"}, "capabilities": {}}},
            {"method": "notifications/initialized"},
            {"id": 2, "method": "tools/list"},
            {"id": 3, "method": "tools/call", "params": {"name": tool, "arguments": {}}},
        ]
        env = {key: value for key, value in os.environ.items()
               if key not in {"JLU_SCHEDULE_CSV", "JLU_GRADES_CSV", "JLU_EXAMS_CSV"}}

        def files():
            return {path.relative_to(root): (path.read_bytes(), path.stat().st_mtime_ns)
                    for path in root.rglob("*") if path.is_file()}

        before = files()
        start = monotonic()
        result = subprocess.run([exe, "--local-cli", root, "mcp"], env=env, text=True, encoding="utf-8",
                                input="".join(json.dumps({"jsonrpc": "2.0", **msg}) + "\n" for msg in messages),
                                capture_output=True, timeout=30)
        elapsed = (monotonic() - start) * 1000
        wait_webview()
        assert result.returncode == 0 and not result.stderr, result
        replies = {reply["id"]: reply["result"] for reply in map(json.loads, result.stdout.splitlines())}
        assert set(replies) == {1, 2, 3} and replies[1]["protocolVersion"] == "2025-11-25", replies
        assert "courses_today" in {item["name"] for item in replies[2]["tools"]}, replies[2]
        assert {rule["keyword"] for rule in replies[3]["structuredContent"]["rules"]} == rules, replies[3]
        after = files()
        changed = {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}
        assert not changed, sorted(changed)
        print(f"PASS R4-4 MCP {label}: 3 replies, identical file bytes/mtime, {elapsed:.1f} ms", flush=True)

    subprocess.run(["node", "--test", Path(__file__).with_name("mcp-stdio.cjs")], check=True)
    readonly_mcp("empty profile", set())
    legacy = generate_legacy()
    original = hashes(legacy)
    first = finish(gui("migration"))
    key = base64.b64decode(backend.get_password(root.name, "storage-key"))
    archive_path = root / "store/v-core_state.enc"
    initial_archive = read_record(archive_path, key, "core_state")
    remembered = initial_archive["auth"]["credentials"]["accounts"]
    assert {"username": "2026123456", "password": "synthetic-migration-value"} in remembered
    report = initial_archive["active"]["migration"]
    assert report["complete"] and not report["issues"]
    assert {
        "credentials.enc", "data/schedule.csv", "data/grades.csv",
        "data/schedule_overlay.json", "data/oa_subscriptions.json",
    } <= set(report["imported"]), report
    assert hashes(legacy) == original
    restarted = finish(gui("migration-restart"))
    assert first == restarted and hashes(legacy) == original, (first, restarted)
    assert read_record(archive_path, key, "core_state") == initial_archive
    print("PASS R3W-11 v1 Python files, encrypted account, schedule, edits, grades and subscriptions, "
          f"migration report, GUI restart and {len(original)} identical v1 SHA-256 hashes", flush=True)

    # The old atomic replacement of this diagnostic log fails under a reader
    # that shares reading and writing but does not allow deletion.
    cli_log = root / "startup-headless.log"
    cli_log.write_text("R6W-2 fixture\n", encoding="utf-8")
    with held_file(cli_log, 3):
        help_result = subprocess.run([exe, "--local-cli", root, "--help"],
                                     text=True, encoding="utf-8", capture_output=True, timeout=30)
    assert help_result.returncode == 0 and help_result.stdout, ("R6W-2 startup-headless.log", help_result)
    assert "process_start_to_ui_ready_ms=" in cli_log.read_text(encoding="utf-8")
    print("PASS R6W-2: CLI startup diagnostics under a reader that denies replacement", flush=True)

    # A filesystem change arrives while another encrypted record is exclusively open.
    watch_probe = root / "store/v-watch-probe.enc"
    write_record(watch_probe, key, "watch-probe", {})
    process = gui("storage")
    try:
        wait_for(process, (root / "storage-checkpoint.json").exists, "GUI did not load its initial archive")
        with held_file(watch_probe, 0):
            gone = root / "store/v-gone.enc"
            write_record(gone, key, "gone", {})
            Event().wait(.5)
            assert process.poll() is None, "R6W-1: a sharing violation closed the GUI"
        wait_for(process, (root / "rescan-checkpoint.json").exists,
                 "R6W-1: GUI did not rescan after the file was released")
        def add(keyword):
            result = subprocess.run(
                [exe, "--local-cli", root, "oa", "subscribe", "add", "-k", keyword, "--json"],
                text=True, encoding="utf-8", capture_output=True, timeout=30,
            )
            assert result.returncode == 0 and json.loads(result.stdout)["keyword"] == keyword, result
        with ThreadPoolExecutor(2) as workers:
            list(workers.map(add, ("CLI 外部写入", "CLI 同时写入")))
        report = finish(process, timeout=10)
        assert report["theme"] == "dark" and "CLI 外部写入" in report["subscriptions"], report
        active = read_record(archive_path, key, "core_state")["active"]
        assert active["prefs"]["theme"] == "dark"
        assert {"CLI 外部写入", "CLI 同时写入"} <= {sub["keyword"] for sub in active["subscriptions"]}
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    print("PASS R6W-1/2 storeChanged + store-cas: GUI recovered and two CLI writers retained all changes", flush=True)
    readonly_mcp("saved profile", {"迁移离线订阅", "CLI 外部写入", "CLI 同时写入"})

    csv = legacy / "data/schedule.csv"
    ics = base / "导出课表.ics"
    fixture = subprocess.run(
        [exe, "--local-cli", root, "ics", csv, "--first-monday", "2026-12-07", "-o", ics],
        text=True, encoding="utf-8", capture_output=True, timeout=30,
    )
    assert fixture.returncode == 0 and "SUMMARY:迁移教务课程" in ics.read_text(encoding="utf-8"), fixture
    stdin = subprocess.run(
        [exe, "--local-cli", root, "ics", "-", "--first-monday", "2026-12-07"],
        input=csv.read_text(encoding="utf-8-sig"), text=True, encoding="utf-8",
        capture_output=True, timeout=30,
    )
    assert stdin.returncode == 0 and "SUMMARY:迁移教务课程" in stdin.stdout, stdin
    rows = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
        "_meta": {"io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {}},
        "name": "courses_in_week", "arguments": {"week": 1},
    }}
    mcp_csv = base / "MCP 私有课表.csv"
    mcp_csv.write_text(csv.read_text(encoding="utf-8-sig").replace("迁移教务课程", "MCP 私有 CSV"),
                       encoding="utf-8-sig")
    mcp = subprocess.run([exe, "--local-cli", root, "mcp"], input=json.dumps(rows) + "\n",
                         text=True, encoding="utf-8", capture_output=True, timeout=30,
                         env=dict(os.environ, JLU_SCHEDULE_CSV=str(mcp_csv)))
    assert mcp.returncode == 0 and "MCP 私有 CSV" in mcp.stdout, mcp
    wait_webview()
    print("PASS R3-21 CLI CSV/ICS and MCP CSV environment path", flush=True)

    snapshots = root / "tray/store/v-snapshot.enc"
    reminders = root / "tray/store/v-reminders.enc"
    intact = read_record(snapshots, key, "snapshot")
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
    user.FindWindowW.restype = wintypes.HWND
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    for mode in ("term", "coverage", "damaged", "missing-reminders"):
        stale = dict(intact)
        now = datetime.now(timezone(timedelta(hours=8)))
        stale["generatedAt"] = (now - timedelta(days=2 if mode == "term" else 15)).isoformat()
        stale["termBoundary"] = str(now.date()) if mode == "term" else None
        stale["coveredThrough"] = str(now.date() - timedelta(days=1)) if mode == "coverage" else None
        if mode == "missing-reminders":
            stale["generatedAt"] = now.isoformat()
            stale["coveredThrough"] = str(now.date() + timedelta(days=7))
            reminders.unlink()
        write_record(snapshots, key, "snapshot", stale)
        if mode == "damaged":
            data = bytearray(snapshots.read_bytes())
            data[-1] ^= 1
            snapshots.write_bytes(data)
        before = snapshots.read_bytes(), reminders.read_bytes() if reminders.exists() else None
        app = gui("tray")
        try:
            wait_for(app, (root / "tray-test-complete.json").exists,
                     f"Tray did not finish local core renewal: {mode}")
            marker = root / "tray-test-complete.json"
            result = json.loads(marker.read_text(encoding="utf-8"))
            assert result["ok"], result
            marker.unlink()
            assert snapshots.read_bytes() != before[0] and reminders.read_bytes() != before[1], mode
            renewed = read_record(snapshots, key, "snapshot")
            assert renewed["generatedAt"] >= str(now.date()), mode
            classes = {"迁移教务课程", "迁移个人修改"}
            assert classes <= {session["title"] for session in renewed["sessions"]}, mode
            assert classes <= {notice["title"] for notice in read_record(reminders, key, "reminders")["pending"]}, mode
        finally:
            window = user.FindWindowW("SuperJLU.Atlas.TestWindow", None)
            pid = wintypes.DWORD()
            user.GetWindowThreadProcessId(window, ctypes.byref(pid))
            if pid.value == app.pid:
                user.PostMessageW(window, 0x0010, 0, 1)  # WM_CLOSE, quit this fixture instance
                app.wait(timeout=10)
            elif app.poll() is None:
                app.kill()
                app.wait()
            wait_webview()
    print("PASS R3W-2/4 hidden local core renewed both caches after term boundary, coverage expiry and tampering",
          flush=True)

    checkpoint = root / "storage-checkpoint.json"
    checkpoint.unlink(missing_ok=True)
    for reason in ("key-missing", "corrupt"):
        data = bytearray(archive_path.read_bytes())
        if reason == "corrupt":
            data[-1] ^= 1
            archive_path.write_bytes(data)
        (root / "self-test.json").unlink(missing_ok=True)
        reset_app = gui("resident-reset" if reason == "key-missing" else reason)
        try:
            if reason == "key-missing":
                wait_for(reset_app, checkpoint.exists, "R5W-6: GUI did not load the old archive")
                checkpoint.unlink()
                backend.delete_password(root.name, "storage-key")
                cli = subprocess.run([exe, "--local-cli", root, "--help"], capture_output=True, timeout=30)
                assert cli.returncode == 0, cli
            assert finish(reset_app, timeout=25)["reason"] == reason
            quarantined = list((root / "storage-quarantine").glob("*/store/v-core_state.enc"))
            assert any(file.read_bytes() == data for file in quarantined), reason
        finally:
            if reset_app.poll() is None:
                reset_app.kill()
                reset_app.wait()
    print("PASS storageReset: corrupt and key-missing ciphertext preserved in quarantine", flush=True)

    for mode in ("cli", "tray"):
        data = bytearray(archive_path.read_bytes())
        data[-1] ^= 1
        archive_path.write_bytes(data)
        if mode == "cli":
            cli = subprocess.run([exe, "--local-cli", root, "--help"], capture_output=True, timeout=30)
            assert cli.returncode == 0, cli
        else:
            assert gui("tray-measure").wait(timeout=30) == 0
            wait_webview()
        recovered_key = base64.b64decode(backend.get_password(root.name, "storage-key"))
        assert archive_path.exists(), f"R6W-3 {mode}: core did not persist a reset"
        assert read_record(archive_path, recovered_key, "core_state")["storageReset"]["reason"] == "corrupt", mode
        assert json.loads((root / "storage-generation.json").read_text())["pending"] is False, mode
    print("PASS R6W-3: GUI, CLI and tray core persisted the cold-start reset", flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    executable = Path(sys.argv[1]).resolve()
    backend = WinVaultKeyring()
    backend.persist = "session"
    with TemporaryDirectory(prefix="atlas-local-flow-") as directory:
        try:
            run(executable, Path(directory), backend)
        finally:
            for root in Path(directory).glob("SuperJLU.Atlas.Local.*"):
                for service in (root.name, root.name + ".Legacy"):
                    if backend.get_password(service, "storage-key") is not None:
                        backend.delete_password(service, "storage-key")
