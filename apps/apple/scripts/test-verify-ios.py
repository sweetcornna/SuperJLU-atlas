#!/usr/bin/env python3
"""Check that an actual Mach-O import fails verification without its reason."""

import plistlib
import runpy
import subprocess
import tempfile
from pathlib import Path


verify_privacy = runpy.run_path(Path(__file__).with_name("verify-ios.py"))["verify_privacy"]

with tempfile.TemporaryDirectory(prefix="superjlu-privacy-") as temporary:
    bundle = Path(temporary)
    executable = bundle / "fixture"
    subprocess.run(["xcrun", "clang", "-x", "c", "-", "-o", executable], input="""
        #include <sys/stat.h>
        #include <sys/mount.h>
        int main(void) {
            struct stat file;
            struct statfs disk;
            return lstat(".", &file) + statfs(".", &disk);
        }
    """, text=True, check=True)
    manifest = {"NSPrivacyTracking": False, "NSPrivacyCollectedDataTypes": [], "NSPrivacyAccessedAPITypes": []}
    for category, reason in [("FileTimestamp", "C617.1"), ("DiskSpace", "E174.1")]:
        (bundle / "PrivacyInfo.xcprivacy").write_bytes(plistlib.dumps(manifest))
        try:
            verify_privacy(bundle, executable, {"FileTimestamp": "C617.1"})
        except ValueError as error:
            assert category in str(error), error
        else:
            raise AssertionError(f"{category} missing from manifest was accepted")
        manifest["NSPrivacyAccessedAPITypes"].append({
            "NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategory" + category,
            "NSPrivacyAccessedAPITypeReasons": [reason],
        })
    (bundle / "PrivacyInfo.xcprivacy").write_bytes(plistlib.dumps(manifest))
    verify_privacy(bundle, executable, {"FileTimestamp": "C617.1"})
