"""Measure fresh-process startup and the process tree working set on Windows."""

import json
import os
from pathlib import Path
import platform
import re
import statistics
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, build_opener

import psutil


URL = "http://127.0.0.1:8765/api/session"
STARTUP_LOG = Path(os.environ["LOCALAPPDATA"]) / "SuperJLU/Atlas/startup.log"
SERVER_HEADERS = ("SuperJLU-UI", "JLUToolkitUI")
BROWSER = """python.exe -c "__import__('pathlib').Path(__import__('os').environ['ATLAS_BENCH_BROWSER_MARKER']).touch()" %s"""
HTTP = build_opener(ProxyHandler({}))


def v1_ready():
    try:
        with HTTP.open(URL, timeout=0.15) as response:
            server = response.headers.get("Server", "")
    except HTTPError as response:
        # The unauthenticated probe normally reports HTTP 401.
        server = response.headers.get("Server", "")
        response.close()
    except (URLError, OSError):
        return False
    return any(header in server for header in SERVER_HEADERS)


def atlas_ready(previous):
    if not STARTUP_LOG.exists() or STARTUP_LOG.stat().st_mtime_ns == previous:
        return None
    marker = re.fullmatch(r"process_start_to_ui_ready_ms=(\d+)\s*", STARTUP_LOG.read_text())
    return int(marker[1]) if marker else None


def working_set(process):
    with process.oneshot():
        parent = process.memory_info().rss
    descendants = 0
    for child in process.children(recursive=True):
        try:
            descendants += child.memory_info().rss
        except psutil.NoSuchProcess:
            continue
    return {"parent_bytes": parent, "descendants_bytes": descendants, "tree_bytes": parent + descendants}


def stop(process):
    children = process.children(recursive=True)
    process.kill()
    for child in children:
        try:
            child.kill()
        except psutil.NoSuchProcess:
            continue
    psutil.wait_procs([process, *children], timeout=10)


def measure(executable, kind, directory):
    directory.mkdir()
    marker = directory / "browser-suppressed"
    environment = os.environ | {
        "TEMP": str(directory),
        "TMP": str(directory),
        "XDG_CONFIG_HOME": str(directory / "config"),
        "WEBVIEW2_USER_DATA_FOLDER": str(directory / "webview2"),
        "JLU_TOOLKIT_NO_KEYRING": "1",
        "BROWSER": BROWSER,
        "ATLAS_BENCH_BROWSER_MARKER": str(marker),
    }
    previous = STARTUP_LOG.stat().st_mtime_ns if STARTUP_LOG.exists() else None
    if kind == "v1" and v1_ready():
        raise RuntimeError("端口 8765 已有旧版 SuperJLU 在响应")

    started = time.perf_counter()
    process = psutil.Popen([str(executable)], env=environment)
    try:
        while True:
            observed = v1_ready() if kind == "v1" else atlas_ready(previous)
            if observed is not None and observed is not False:
                break
            if process.poll() is not None or time.perf_counter() - started >= 30:
                raise RuntimeError(f"{kind} 启动未到达就绪点")
            time.sleep(0.01)
        observed_ms = round((time.perf_counter() - started) * 1000, 3)
        ready_ms = observed_ms if kind == "v1" else observed
        time.sleep(5)
        samples = []
        for index in range(3):
            if index:
                time.sleep(1)
            samples.append(working_set(process))
        result = {
            "startup_ms": ready_ms,
            "observed_ms": observed_ms,
            "working_set_samples": samples,
            "steady_tree_working_set_bytes": statistics.median(sample["tree_bytes"] for sample in samples),
        }
        if kind == "v1":
            result["browser_override_observed"] = marker.exists()
        return result
    finally:
        stop(process)


def main(v1, atlas, outfile):
    programs = {"v1": Path(v1).resolve(), "atlas": Path(atlas).resolve()}
    results = {"v1": [], "atlas": []}
    with TemporaryDirectory(prefix="atlas-windows-bench-") as scratch:
        for index in range(5):
            order = ("v1", "atlas") if index % 2 == 0 else ("atlas", "v1")
            for kind in order:
                result = measure(programs[kind], kind, Path(scratch) / f"{kind}-{index + 1}")
                results[kind].append(result)
                print(f"{kind} {index + 1}: {result['startup_ms']} ms, {result['steady_tree_working_set_bytes']} B", flush=True)

    report = {
        "runner": {
            "os": platform.platform(),
            "architecture": platform.machine(),
            "image": os.environ.get("ImageOS"),
            "image_version": os.environ.get("ImageVersion"),
            "atlas_commit": os.environ.get("GITHUB_SHA"),
        },
        "measurement": {
            "v1_ready": "HTTP response from SuperJLU on 127.0.0.1:8765; 401 accepted",
            "atlas_ready": "native process_start_to_ui_ready_ms startup marker",
            "atlas_ui": "production" if Path("packages/ui/dist/index.html").is_file() else "placeholder",
            "browser_override": BROWSER,
            "working_set_scope": "measured launcher process and its descendants; shared pages may be counted per process",
            "working_set_sampling_seconds_after_ready": [5, 6, 7],
        },
    }
    for kind, runs in results.items():
        report[kind] = {
            "executable_bytes": programs[kind].stat().st_size,
            "median_startup_ms": statistics.median(run["startup_ms"] for run in runs),
            "median_steady_tree_working_set_bytes": statistics.median(run["steady_tree_working_set_bytes"] for run in runs),
            "runs": runs,
        }
    Path(outfile).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])
