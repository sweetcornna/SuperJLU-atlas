"""Compare the old shell, Atlas and the official v1 plus an isolated Edge window."""
import ctypes
from contextlib import contextmanager
from ctypes import wintypes
import json
import os
from pathlib import Path
import platform
import re
import shutil
import socket
from statistics import median
import sys
from tempfile import TemporaryDirectory
import time
import winreg
from urllib.error import URLError
from urllib.request import urlopen

import psutil
import websocket

user = ctypes.WinDLL("user32", use_last_error=True)
user.FindWindowW.argtypes = (wintypes.LPCWSTR, wintypes.LPCWSTR)
user.FindWindowW.restype = wintypes.HWND
user.PostMessageW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
user.IsWindowVisible.argtypes = (wintypes.HWND,)
root = Path(os.environ["LOCALAPPDATA"]) / "SuperJLU/Atlas"
startup = root / "startup.log"
edge = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft/Edge/Application/msedge.exe"
trial_flags = "--renderer-process-limit=1 --disable-features=SpareRendererForSitePerProcess --disable-spell-checking"
mark = re.compile(r"(?:process_start_to_ui_ready|webview_reopen_to_ui_ready)_ms=(\d+)")


def await_value(read, process, message, seconds=35):
    deadline = time.perf_counter() + seconds
    while True:
        value = read()
        if value:
            return value
        if time.perf_counter() > deadline or process.poll() is not None:
            raise AssertionError(message)
        time.sleep(.025)


def startup_marker(previous):
    if startup.exists() and startup.stat().st_mtime_ns > previous:
        match = mark.fullmatch(startup.read_text().strip())
        if match:
            return int(match[1])


def window():
    return user.FindWindowW("SuperJLU.Atlas.Window", None)


def tree(process, extra=()):
    processes = {item.pid: item for item in [process, *process.children(recursive=True), *extra]}
    metrics = {"working_set_bytes": 0, "private_bytes": 0, "processes": 0}
    for item in processes.values():
        try:
            memory = item.memory_info()
        except psutil.NoSuchProcess:
            continue
        metrics["working_set_bytes"] += memory.rss
        metrics["private_bytes"] += memory.private
        metrics["processes"] += 1
    return metrics


def steady(process, extra=lambda: ()):
    time.sleep(5)
    samples = [tree(process, extra())]
    for _ in range(2):
        time.sleep(1)
        samples.append(tree(process, extra()))
    return {key: median(row[key] for row in samples) for key in samples[0]}


def stop(process, extra=(), hwnd=None):
    processes = {item.pid: item for item in [process, *process.children(recursive=True), *extra]}
    if hwnd:
        user.PostMessageW(hwnd, 0x0010, 0, 1)  # explicit quit
        process.wait(timeout=8)
        _, alive = psutil.wait_procs(processes.values(), timeout=5)
    else:
        alive = list(processes.values())
    for item in alive:
        try:
            item.kill()
        except psutil.NoSuchProcess:
            pass
    psutil.wait_procs(alive, timeout=5)


def atlas_run(exe, profile, flags="", stages=False):
    environment = os.environ | {"WEBVIEW2_USER_DATA_FOLDER": str(profile)}
    previous = startup.stat().st_mtime_ns if startup.exists() else 0
    process = psutil.Popen([str(exe)], env=environment)
    try:
        ready = await_value(lambda: startup_marker(previous), process, "Atlas ui.ready missing")
        result = {"startup_ms": ready, "visible": steady(process)}
        assert (profile / "EBWebView").is_dir(), "WebView2 did not use the benchmark profile"
        if flags:
            arguments = {}
            for item in process.children(recursive=True):
                if item.name().lower() != "msedgewebview2.exe":
                    continue
                try:
                    command = item.cmdline()
                except psutil.NoSuchProcess:
                    continue
                if any(argument.startswith("--type=") for argument in command):
                    continue
                for argument in command:
                    key, _, value = argument.partition("=")
                    arguments[key] = value
            observed = []
            for flag in flags.split():
                key, _, value = flag.partition("=")
                if key in arguments and value in arguments[key].split(","):
                    observed.append(flag)
            result["observed_flags"] = observed
        if stages:
            result["startup_stages_ms"] = {
                name.removesuffix("_ms"): int(value) for name, value in
                (line.split("=") for line in (root / "webview-startup.log").read_text().splitlines())
            }
        return result
    finally:
        stop(process, hwnd=window())


def atlas_tray(exe, profile):
    environment = os.environ | {"WEBVIEW2_USER_DATA_FOLDER": str(profile)}
    previous = startup.stat().st_mtime_ns
    process = psutil.Popen([str(exe)], env=environment)
    try:
        await_value(lambda: startup_marker(previous), process, "Atlas ui.ready missing")
        hwnd = window()
        user.PostMessageW(hwnd, 0x0010, 0, 0)  # close window, retain WebView
        await_value(lambda: not user.IsWindowVisible(hwnd), process, "Atlas window did not hide")
        suspended = steady(process)
        user.PostMessageW(hwnd, 0x0111, 4, 0)  # same command as 托盘 → 仅保留托盘
        await_value(lambda: not process.children(recursive=True), process, "WebView2 processes did not exit")
        tray_only = steady(process)
        previous = startup.stat().st_mtime_ns
        subprocess = psutil.Popen([str(exe)], env=environment)
        assert subprocess.wait(timeout=10) == 0
        reopened = await_value(lambda: startup_marker(previous), process, "Atlas did not reopen from tray")
        return {"suspended": suspended, "tray_only": tray_only, "reopen_ms": reopened}
    finally:
        stop(process, hwnd=window())


def local_port():
    with socket.socket() as handle:
        handle.bind(("127.0.0.1", 0))
        return handle.getsockname()[1]


def edge_ready(port):
    try:
        with urlopen(f"http://127.0.0.1:{port}/json/list", timeout=.3) as result:
            pages = json.load(result)
        page = next((tab for tab in pages if tab["url"].startswith("http://127.0.0.1:8765/")), None)
        if not page:
            return False
        connection = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=.3, suppress_origin=True)
        try:
            connection.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {
                "expression": "document.readyState === 'complete' && !!document.querySelector('#t-kb')"
            }}))
            value = json.loads(connection.recv())
            return value.get("result", {}).get("result", {}).get("value")
        finally:
            connection.close()
    except (URLError, OSError, websocket.WebSocketException):
        return False


def edge_tree(profile):
    matches = []
    profile_option = "--user-data-dir=" + str(profile)
    psutil.process_iter.cache_clear()
    for item in psutil.process_iter(["name", "cmdline"]):
        command = item.info["cmdline"] or ()
        if item.info["name"] != "msedge.exe" or profile_option not in command or any(
            arg.startswith("--type=") for arg in command
        ):
            continue
        try:
            matches.extend([item, *item.children(recursive=True)])
        except psutil.NoSuchProcess:
            continue
    return matches


def v1_run(exe, directory):
    directory.mkdir()
    profile = directory / "edge"
    port = local_port()
    command = (f'"{edge}" "--user-data-dir={profile}" --no-first-run --no-default-browser-check '
               f'"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1" --window-size=1000,700 --remote-debugging-port={port} "--app=%s"')
    environment = os.environ | {
        "BROWSER": command, "TEMP": str(directory), "TMP": str(directory),
        "XDG_CONFIG_HOME": str(directory / "config"), "JLU_TOOLKIT_NO_KEYRING": "1",
    }
    started = time.perf_counter()
    process = psutil.Popen([str(exe)], env=environment)
    try:
        await_value(lambda: edge_ready(port), process, "Official v1 page did not open in Edge")
        ready = round((time.perf_counter() - started) * 1000)
        browsers = edge_tree(profile)
        assert browsers, "isolated Edge process tree was missing"
        return {"startup_ms": ready, "visible": steady(process, lambda: edge_tree(profile))}
    finally:
        stop(process, edge_tree(profile))


def aggregate(rows):
    return {
        "startup_ms": median(row["startup_ms"] for row in rows),
        **{key: median(row["visible"][key] for row in rows) for key in rows[0]["visible"]},
    }


@contextmanager
def isolated_data(scratch):
    # The pre-v1.3 binary reads JLUT1 records. Give it its own Atlas data between rounds.
    current = scratch / "current-data"
    old = scratch / "old-data"
    if root.exists():
        root.rename(current)
    try:
        if old.exists():
            old.rename(root)
        yield
    finally:
        if root.exists():
            root.rename(old)
        if current.exists():
            current.rename(root)


def main(v1, old, atlas, output, old_msix=None, atlas_msix=None):
    programs = {name: Path(path).resolve() for name, path in [("v1_edge", v1), ("old_shell", old), ("atlas", atlas)]}
    rows = {name: [] for name in [*programs, "atlas_flags", "atlas_fresh_profile"]}
    with TemporaryDirectory(prefix="atlas-bench-") as scratch_name:
        scratch = Path(scratch_name)
        trial = scratch / (scratch.name + ".exe")
        shutil.copy2(programs["atlas"], trial)
        # The elevated CI runner honors machine policy. The unique executable name scopes the value.
        policy_path = r"Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
        with winreg.CreateKey(winreg.HKEY_LOCAL_MACHINE, policy_path) as policy:
            winreg.SetValueEx(policy, trial.name, 0, winreg.REG_SZ, trial_flags)
            try:
                for index in range(5):
                    rows["v1_edge"].append(v1_run(programs["v1_edge"], scratch / f"v1-{index}"))
                    with isolated_data(scratch):
                        rows["old_shell"].append(atlas_run(programs["old_shell"], scratch / "old"))
                    rows["atlas"].append(atlas_run(programs["atlas"], scratch / "atlas", stages=True))
                    rows["atlas_flags"].append(atlas_run(trial, scratch / "trial", trial_flags, stages=True))
                    rows["atlas_fresh_profile"].append(atlas_run(programs["atlas"], scratch / f"fresh-{index}", stages=True))
                    print(f"Round {index + 1}", {key: aggregate(value) for key, value in rows.items()},
                          "observed flags:", rows["atlas_flags"][-1]["observed_flags"], flush=True)
            finally:
                winreg.DeleteValue(policy, trial.name)
        tray = atlas_tray(programs["atlas"], scratch / "atlas")
    report = {
        "runner": platform.platform(), "image": os.environ.get("ImageVersion"), "trial_flags": trial_flags,
        "exe_bytes": {name: path.stat().st_size for name, path in programs.items()},
        "samples": rows, "medians": {key: aggregate(value) for key, value in rows.items()}, "tray": tray,
    }
    if old_msix and atlas_msix:
        report["msix_bytes"] = {"old_shell": Path(old_msix).stat().st_size, "atlas": Path(atlas_msix).stat().st_size}
    print(json.dumps({key: value for key, value in report.items() if key != "samples"}), flush=True)
    Path(output).write_text(json.dumps(report, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])
