"""Exercise the packaged release bundle and verify disabled debug entry points."""
import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import subprocess
import sys
from threading import Event
import time


exe = Path(sys.argv[1]).resolve()
binary = exe.read_bytes()
for marker in (b"atlas-e2e", b"__mockHost", b"__atlas/test/", b"test.complete"):
    assert marker not in binary and marker.decode().encode("utf-16le") not in binary, marker
for flag in ("--simulator", "--self-test", "--simulator-test", "--local-test", "--local-cli"):
    probe = subprocess.run([exe, flag, exe.parent / "unexpected-debug-data", "1"],
                           text=True, encoding="utf-8", capture_output=True, timeout=30)
    assert probe.returncode != 0 and flag in probe.stderr, probe
    assert not (exe.parent / "unexpected-debug-data").exists()
print("Release bundle contains the real UI and rejects the debug switches", flush=True)
log = Path(os.environ["LOCALAPPDATA"]) / "SuperJLU/Atlas/startup.log"
old = log.stat().st_mtime_ns if log.exists() else 0
user = ctypes.WinDLL("user32", use_last_error=True)
user.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
user.FindWindowW.restype = wintypes.HWND
user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user.IsWindowVisible.argtypes = [wintypes.HWND]
user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]


def until(predicate, message, seconds=30):
    deadline = time.monotonic() + seconds
    while not predicate():
        if time.monotonic() >= deadline or app.poll() is not None:
            raise AssertionError(message)
        Event().wait(.05)


app = subprocess.Popen([exe])
window = None
try:
    error_log = log.with_name("error.txt")
    until(lambda: error_log.exists() or (log.exists() and log.stat().st_mtime_ns > old),
          "Release shell did not reach ui.ready")
    assert not error_log.exists(), error_log.read_text(encoding="utf-8") if error_log.exists() else ""
    print("Release " + log.read_text().strip(), flush=True)
    window = user.FindWindowW("SuperJLU.Atlas.Window", None)
    pid = wintypes.DWORD()
    user.GetWindowThreadProcessId(window, ctypes.byref(pid))
    assert pid.value == app.pid
    user.ShowWindow(window, 0)  # SW_HIDE
    until(lambda: not user.IsWindowVisible(window), "Release window was not hidden")
    subprocess.run([exe], check=True, timeout=10)
    until(lambda: user.IsWindowVisible(window), "Second launch did not activate existing window")
    print("Release single-instance activation passed", flush=True)
finally:
    if window and app.poll() is None:
        user.PostMessageW(window, 0x0010, 0, 1)  # WM_CLOSE, explicit quit for this process
        app.wait(timeout=10)
    if app.poll() is None:
        app.kill()
        app.wait()

# Recreate the interval after the ready event is signaled and the old window is destroyed.
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
kernel.CreateMutexW.restype = wintypes.HANDLE
kernel.CreateEventW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR]
kernel.CreateEventW.restype = wintypes.HANDLE
for name in ("SetEvent", "ResetEvent", "ReleaseMutex", "CloseHandle"):
    getattr(kernel, name).argtypes = [wintypes.HANDLE]
mutex = kernel.CreateMutexW(None, True, r"Local\SuperJLU.Atlas.Window.Instance")
ready = kernel.CreateEventW(None, True, True, r"Local\SuperJLU.Atlas.Window.Created")
assert mutex and ready and kernel.SetEvent(ready)
try:
    app = subprocess.Popen([exe, "superjlu://tab/notices"])
    try:
        app.wait(timeout=1)
    except subprocess.TimeoutExpired:
        pass
    assert app.poll() is None, "R5W-11: link process exited after finding no recipient"
finally:
    kernel.ResetEvent(ready)
    kernel.ReleaseMutex(mutex)
    kernel.CloseHandle(ready)
    kernel.CloseHandle(mutex)
window = None
try:
    until(lambda: user.FindWindowW("SuperJLU.Atlas.Window", None), "R5W-11: link process did not take over")
    window = user.FindWindowW("SuperJLU.Atlas.Window", None)
    pid = wintypes.DWORD()
    user.GetWindowThreadProcessId(window, ctypes.byref(pid))
    assert pid.value == app.pid
    print("R5W-11: deep-link process took over after the first window disappeared", flush=True)
finally:
    if window and app.poll() is None:
        user.PostMessageW(window, 0x0010, 0, 1)
        app.wait(timeout=10)
    if app.poll() is None:
        app.kill()
        app.wait()
