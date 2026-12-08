#!/usr/bin/env python3
"""Verify the exported App Store app and its Widget without printing signing IDs."""

import os
import plistlib
import re
import subprocess
import sys
from pathlib import Path

API_PREFIX = "NSPrivacyAccessedAPICategory"
REQUIRED_API = {
    "FileTimestamp": (
        r"_(?:fstatat|fstat|lstat|stat|getattrlist(?:at|bulk)?|fgetattrlist)(?:\$[A-Z0-9_]+)?",
        r"(?:NSURL(?:ContentModification|Creation)DateKey|NSFile(?:Creation|Modification)Date|"
        r"contentModificationDateKey|creationDateKey|fileModificationDate|creationDate|modificationDate)",
    ),
    "SystemBootTime": (
        r"_(?:mach_absolute_time|clock_gettime_nsec_np)",
        r"systemUptime",
    ),
    "DiskSpace": (
        r"_(?:f?statfs|f?statvfs|getattrlist|fgetattrlist)(?:\$[A-Z0-9_]+)?",
        r"(?:volume(?:AvailableCapacity(?:ForImportantUsage|ForOpportunisticUsage)?|TotalCapacity)Key|"
        r"system(?:FreeSize|Size)|NSFileSystem(?:FreeSize|Size))",
    ),
    "ActiveKeyboards": (r"activeInputModes",),
    "UserDefaults": (r"(?:_OBJC_(?:CLASS|METACLASS)_\$_)?(?:NS)?UserDefaults",),
}


def read_plist(*command):
    return plistlib.loads(subprocess.check_output(command))


def required_api_usage(executable):
    imported = subprocess.check_output(["xcrun", "nm", "-uj", executable])
    symbols = subprocess.check_output(["xcrun", "swift-demangle", "--compact"], input=imported, text=False).decode()
    selectors = subprocess.check_output(
        ["xcrun", "otool", "-v", "-s", "__TEXT", "__objc_methname", executable], text=True
    )
    names = symbols + "\n" + "\n".join(
        line.split(maxsplit=1)[1] for line in selectors.splitlines() if re.match(r"^[0-9a-f]{8,}\s+\S", line)
    )
    return {
        category: sorted(set(hits))
        for category, patterns in REQUIRED_API.items()
        if (hits := re.findall(r"(?<![A-Za-z0-9])(?:" + "|".join(patterns) + r")(?![A-Za-z0-9])", names))
    }


def verify_privacy(bundle, executable, required_reasons):
    manifest = plistlib.loads((bundle / "PrivacyInfo.xcprivacy").read_bytes())
    if manifest.get("NSPrivacyTracking") is not False or manifest.get("NSPrivacyCollectedDataTypes") != []:
        raise ValueError(f"{bundle.name}：隐私清单与本地处理策略不符")
    reasons = {entry["NSPrivacyAccessedAPIType"].removeprefix(API_PREFIX): entry["NSPrivacyAccessedAPITypeReasons"]
               for entry in manifest.get("NSPrivacyAccessedAPITypes", [])}
    usage = required_api_usage(executable)
    for category in usage:
        if not reasons.get(category):
            raise ValueError(f"{bundle.name}：{category} 缺少用途声明（{', '.join(usage[category])}）")
    for category, reason in required_reasons.items():
        if reason not in reasons.get(category, []):
            raise ValueError(f"{bundle.name}：{category} 缺少 {reason}")
    if set(reasons) - usage.keys():
        raise ValueError(f"{bundle.name}：隐私清单声明了无符号命中的类别 {', '.join(sorted(set(reasons) - usage.keys()))}")
    print(f"{bundle.name}：隐私 API 扫描 "
          + ("；".join(f"{category} = {', '.join(hits)}" for category, hits in usage.items()) or "无命中"),
          flush=True)


def verify(bundle, team):
    def require(condition, detail):
        if not condition:
            sys.exit(f"{bundle.name}：{detail}")

    subprocess.run(["codesign", "--verify", "--strict", "-vvvv", bundle], check=True)
    signed = read_plist("codesign", "-d", "--entitlements", ":-", "--xml", bundle)
    profile = read_plist("security", "cms", "-D", "-i", bundle / "embedded.mobileprovision")
    allowed = profile["Entitlements"]
    info = plistlib.loads((bundle / "Info.plist").read_bytes())
    executable = bundle / info["CFBundleExecutable"]
    identifier = team + "." + info["CFBundleIdentifier"]
    shared_group = team + ".io.github.sweetcornna.superjlu.shared"

    groups = [shared_group] if bundle.suffix == ".appex" else [identifier, shared_group]
    require(signed.get("keychain-access-groups") == groups, "钥匙串访问组与签名目标不符")
    require(info.get("SuperJLUWidgetKeychainGroup") == shared_group, "快照访问组配置与签名不符")
    if bundle.suffix == ".app":
        require(info.get("SuperJLUPrivateKeychainGroup") == identifier, "主密钥访问组配置与签名不符")
    required_reasons = {"SystemBootTime": "35F9.1"}
    if bundle.suffix == ".app":
        required_reasons["FileTimestamp"] = "C617.1"
    verify_privacy(bundle, executable, required_reasons)
    app_group = "group.io.github.sweetcornna.superjlu"
    group_key = "com.apple.security.application-groups"
    require(signed.get(group_key) == [app_group] and app_group in allowed.get(group_key, []),
            "签名或描述文件缺少小组件 App Group")
    require(signed.get("application-identifier") == allowed.get("application-identifier") == identifier,
            "签名、包 ID 和描述文件不匹配")
    require(team + ".*" in allowed.get("keychain-access-groups", []), "描述文件缺少钥匙串访问组通配权限")
    require("ProvisionedDevices" not in profile and not profile.get("ProvisionsAllDevices")
            and allowed.get("get-task-allow") is False and allowed.get("beta-reports-active") is True
            and not signed.get("get-task-allow"), "描述文件类型应为 App Store")
    for setting, key in [("APPLE_VERSION", "CFBundleShortVersionString"), ("APPLE_BUILD_NUMBER", "CFBundleVersion")]:
        value = os.environ.get(setting)
        require(not value or info[key] == value, f"{key} 与发布参数不符")

    print(f"{bundle.name}：App Store 描述文件与共享钥匙串签名通过，"
          f"版本 {info['CFBundleShortVersionString']}，构建 {info['CFBundleVersion']}，"
          f"可执行文件 {executable.stat().st_size} 字节", flush=True)


if __name__ == "__main__":
    app = Path(sys.argv[1])
    team_id = os.environ["APPLE_TEAM_ID"]
    try:
        verify(app, team_id)
        verify(app / "PlugIns/SuperJLUWidget.appex", team_id)
        for framework in app.rglob("*.framework"):
            info = plistlib.loads((framework / "Info.plist").read_bytes())
            verify_privacy(framework, framework / info["CFBundleExecutable"], {})
        for library in app.rglob("*.dylib"):
            if library.parent.suffix != ".framework" and required_api_usage(library):
                sys.exit(f"{library.name}：独立动态库使用了须声明用途的 API")
    except ValueError as error:
        sys.exit(str(error))
