#!/usr/bin/env python3
"""Verify the exported App Store app and its Widget without printing signing IDs."""

import os
import plistlib
import subprocess
import sys
from pathlib import Path


def read_plist(*command):
    return plistlib.loads(subprocess.check_output(command))


def verify(bundle, team):
    def require(condition, detail):
        if not condition:
            sys.exit(f"{bundle.name}：{detail}")

    subprocess.run(["codesign", "--verify", "--strict", "-vvvv", bundle], check=True)
    signed = read_plist("codesign", "-d", "--entitlements", ":-", "--xml", bundle)
    profile = read_plist("security", "cms", "-D", "-i", bundle / "embedded.mobileprovision")
    allowed = profile["Entitlements"]
    info = plistlib.loads((bundle / "Info.plist").read_bytes())
    identifier = team + "." + info["CFBundleIdentifier"]
    shared_group = team + ".io.github.sweetcornna.superjlu.shared"

    groups = [shared_group] if bundle.suffix == ".appex" else [identifier, shared_group]
    require(signed.get("keychain-access-groups") == groups, "钥匙串访问组与签名目标不符")
    require(info.get("SuperJLUWidgetKeychainGroup") == shared_group, "快照访问组配置与签名不符")
    if bundle.suffix == ".app":
        require(info.get("SuperJLUPrivateKeychainGroup") == identifier, "主密钥访问组配置与签名不符")
    manifest = read_plist("xcrun", "plutil", "-convert", "xml1", "-o", "-", bundle / "PrivacyInfo.xcprivacy")
    require(manifest.get("NSPrivacyTracking") is False and manifest.get("NSPrivacyCollectedDataTypes") == [],
            "隐私清单与本地处理策略不符")
    require({"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategorySystemBootTime",
             "NSPrivacyAccessedAPITypeReasons": ["35F9.1"]} in manifest.get("NSPrivacyAccessedAPITypes", []),
            "隐私清单缺少本地计时用途")
    require("com.apple.security.application-groups" not in signed, "签名仍含 App Group")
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
          f"可执行文件 {(bundle / info['CFBundleExecutable']).stat().st_size} 字节", flush=True)


if __name__ == "__main__":
    app = Path(sys.argv[1])
    team_id = os.environ["APPLE_TEAM_ID"]
    verify(app, team_id)
    verify(app / "PlugIns/SuperJLUWidget.appex", team_id)
