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


def test_third_window():
    """Keep the mutex owned while withdrawing and replacing the ready window."""
    proc_type = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT,
                                 wintypes.WPARAM, wintypes.LPARAM)

    class WindowClass(ctypes.Structure):
        _fields_ = [("style", wintypes.UINT), ("proc", proc_type), ("class_extra", ctypes.c_int),
                    ("window_extra", ctypes.c_int), ("instance", wintypes.HINSTANCE),
                    ("icon", wintypes.HICON), ("cursor", wintypes.HANDLE), ("brush", wintypes.HBRUSH),
                    ("menu", wintypes.LPCWSTR), ("name", wintypes.LPCWSTR)]

    class CopyData(ctypes.Structure):
        _fields_ = [("kind", ctypes.c_size_t), ("size", wintypes.DWORD), ("text", ctypes.c_void_p)]

    class_name = "SuperJLU.Atlas.Window"
    link = "superjlu://tab/notices"
    attempts = []
    accepting = False
    user.DefWindowProcW.argtypes = proc_type._argtypes_
    user.DefWindowProcW.restype = ctypes.c_ssize_t
    user.RegisterClassW.argtypes = [ctypes.POINTER(WindowClass)]
    user.RegisterClassW.restype = wintypes.ATOM
    user.CreateWindowExW.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
                                     ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HWND,
                                     wintypes.HMENU, wintypes.HINSTANCE, ctypes.c_void_p]
    user.CreateWindowExW.restype = wintypes.HWND
    user.DestroyWindow.argtypes = [wintypes.HWND]
    user.PeekMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND,
                                 wintypes.UINT, wintypes.UINT, wintypes.UINT]
    kernel.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    kernel.GetModuleHandleW.restype = wintypes.HMODULE

    @proc_type
    def respond(hwnd, message, wparam, lparam):
        if message == 0x004a:  # WM_COPYDATA
            packet = ctypes.cast(lparam, ctypes.POINTER(CopyData)).contents
            attempts.append((hwnd, ctypes.wstring_at(packet.text), packet.kind))
            return int(accepting)
        return user.DefWindowProcW(hwnd, message, wparam, lparam)

    def pump():
        # PeekMessage dispatches the synchronous WM_COPYDATA sent by the contender.
        user.PeekMessageW(ctypes.byref(wintypes.MSG()), None, 0, 0, 1)
        return attempts

    instance = kernel.GetModuleHandleW(None)
    assert user.RegisterClassW(ctypes.byref(WindowClass(proc=respond, instance=instance, name=class_name)))
    mutex = kernel.CreateMutexW(None, True, r"Local\SuperJLU.Atlas.Window.Instance")
    ready = kernel.CreateEventW(None, True, False, r"Local\SuperJLU.Atlas.Window.Created")

    def create():
        hwnd = user.CreateWindowExW(0, class_name, "Deep link fixture", 0, 0, 0, 0, 0,
                                    None, None, instance, None)
        assert hwnd and kernel.SetEvent(ready)
        return hwnd

    window = create()
    contender = subprocess.Popen([exe, link])
    try:
        deadline = time.monotonic() + 10
        while not pump() and time.monotonic() < deadline:
            Event().wait(.01)
        assert attempts == [(window, link, 0x534a4c55)], attempts
        assert kernel.ResetEvent(ready) and user.DestroyWindow(window)
        accepting = True
        window = create()
        deadline = time.monotonic() + 10
        while contender.poll() is None and time.monotonic() < deadline:
            pump()
            Event().wait(.01)
        assert contender.poll() == 0 and attempts[-1] == (window, link, 0x534a4c55) and len(attempts) >= 2, (
            "R6W-7: the contender did not forward to the newly ready window", attempts)
        print("PASS R6W-7: deep link reached the new owner while the mutex remained held", flush=True)
    finally:
        if contender.poll() is None:
            contender.kill()
            contender.wait()
        user.DestroyWindow(window)
        kernel.ResetEvent(ready)
        kernel.ReleaseMutex(mutex)
        kernel.CloseHandle(ready)
        kernel.CloseHandle(mutex)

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

test_third_window()
