"""Check the manifest, backup rules and shipped code in the assembled release APK."""
import os
import re
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

apk_path = sys.argv[1]
sdk = Path(os.environ.get("ANDROID_HOME") or os.environ["ANDROID_SDK_ROOT"])
aapt2 = max(sdk.glob("build-tools/*/aapt2"),
            key=lambda tool: tuple(map(int, re.findall(r"\d+", tool.parent.name))))
android_ns = "http://schemas.android.com/apk/res/android:"


def dump(kind, *options):
    return subprocess.check_output([aapt2, "dump", kind, *options, apk_path], text=True)


def elements(file):
    stack = []
    for line in dump("xmltree", "--file", file).splitlines():
        stripped = line.lstrip()
        depth = len(line) - len(stripped)
        if stripped.startswith("E: "):
            while stack and stack[-1][0] >= depth:
                stack.pop()
            name, attributes = stripped.split()[1], {}
            stack.append((depth, name, attributes))
            yield tuple(entry[1] for entry in stack), attributes
        elif stripped.startswith("A: "):
            name, value = stripped[3:].split("=", 1)
            name = name.split("(", 1)[0].removeprefix(android_ns)
            stack[-1][2][name] = value.split(" (Raw: ", 1)[0].strip('"')


application, = [attrs for path, attrs in elements("AndroidManifest.xml")
                if path == ("manifest", "application")]
assert application.get("allowBackup") == "false", "release 必须关闭 allowBackup"
assert application.get("debuggable", "false") == "false", "release 必须关闭 debuggable"
rule = application.get("dataExtractionRules", "").removeprefix("@")
assert re.fullmatch(r"0x[\da-f]+", rule), "release 缺少 dataExtractionRules"
resource = re.search(rf"(?m)^    resource {rule} xml/host_data_extraction\n((?:      .+\n)+)",
                     dump("resources"))
assert resource, "dataExtractionRules 未引用 host_data_extraction"
paths = re.findall(r"\(file\) (\S+) type=XML", resource.group(1))
assert paths, "APK 缺少数据提取规则 XML"
for path in paths:
    rules = list(elements(path))
    for mode in ("cloud-backup", "device-transfer"):
        excluded = {attrs.get("domain") for tags, attrs in rules
                    if tags == ("data-extraction-rules", mode, "exclude") and attrs.get("path") == "."}
        assert {"root", "file", "database", "sharedpref"} <= excluded, f"{mode} 未完整排除应用数据"

with ZipFile(apk_path) as apk:
    files = apk.namelist()
    assert "assets/index.html" in files and "assets/main.js" in files
    assert any(name.startswith("assets/chunks/") for name in files)
    html = apk.read("assets/index.html").decode()
    preload = re.findall(r'<link rel="modulepreload" href="\./([^"]+)">', html)
    assert preload and all(f"assets/{path}" in files for path in preload), "缺少核心启动块的预加载"
    assert html.index('rel="modulepreload"') < html.index('<script type="module"')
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

print("Release APK: 真实 UI/核心，无调试入口或原生库，已禁用备份、迁移和调试")
