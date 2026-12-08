"""Measure the actual WebView2 process tree and close the fixture window."""
import ctypes
from ctypes import wintypes
import json
from pathlib import Path
import sys
from time import sleep
import winreg

import psutil


mode = sys.argv[1]
if mode == "browser-policy":
    # The elevated runner uses the per-executable machine policy for WebView2 flags.
    key = r"Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
    name = Path(sys.argv[2]).name
    with winreg.CreateKey(winreg.HKEY_LOCAL_MACHINE, key) as policy:
        if len(sys.argv) == 4:
            winreg.SetValueEx(policy, name, 0, winreg.REG_SZ, sys.argv[3])
        else:
            winreg.DeleteValue(policy, name)
    sys.exit()

app = psutil.Process(int(sys.argv[2]))
if mode == "browser-args":
    for child in app.children(recursive=True):
        print(child.pid, [arg for arg in child.cmdline()
                          if arg.startswith(("--user-data-dir=", "--remote-debugging-", "--host-resolver-rules="))])
elif mode == "memory":
    def capture():
        records = []
        for process in [app, *app.children(recursive=True)]:
            try:
                info = process.memory_info()
                records.append((info.rss, info.private))
            except psutil.NoSuchProcess:
                pass
        return {"workingSetBytes": sum(row[0] for row in records),
                "privateBytes": sum(row[1] for row in records), "processes": len(records)}

    sleep(5)
    print(json.dumps(capture()))
else:
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
    user.FindWindowW.restype = wintypes.HWND
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    window = user.FindWindowW("SuperJLU.Atlas.TestWindow", None)
    pid = wintypes.DWORD()
    user.GetWindowThreadProcessId(window, ctypes.byref(pid))
    assert pid.value == app.pid
    children = app.children(recursive=True)
    assert user.PostMessageW(window, 0x0010, 0, 1)  # WM_CLOSE, explicit quit
    _, remaining = psutil.wait_procs([app, *children], timeout=10)
    assert not remaining, [process.pid for process in remaining]
