"""Check that the assembled release APK has the real UI and no debug host entry points."""
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as apk:
    files = apk.namelist()
    assert "assets/index.html" in files and "assets/main.js" in files
    assert any(name.startswith("assets/chunks/") for name in files)
    assert not any(name.startswith(("assets/testpage/", "lib/")) for name in files)
    scripts = b"".join(apk.read(name) for name in files if name.startswith("assets/") and name.endswith(".js"))
    dex = b"".join(apk.read(name) for name in files if name.endswith(".dex"))
    resources = b"".join(apk.read(name) for name in files if name.startswith("res/") and name.endswith(".xml"))
    for marker in (b"__mockHost", b"__androidE2E", b"androidSimulatorPort"):
        assert marker not in scripts, marker
    for marker in (b"superjlu.simulatorPort", b"superjlu.testpage", b"superjlu.testCase",
                   b"StoreRaceService", b"setWebContentsDebuggingEnabled", b"127.0.0.1"):
        assert marker not in dex, marker
    for encoding in ("ascii", "utf-16-le"):
        assert "127.0.0.1".encode(encoding) not in resources

print("Release APK: 真实 UI/核心，无调试页、模拟器入口或原生库")
