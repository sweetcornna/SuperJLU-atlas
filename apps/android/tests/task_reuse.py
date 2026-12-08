"""R3A-1. Run with a debug APK installed on emulator-5554."""
import re
import subprocess

PACKAGE = "io.github.sweetcornna.superjlu"
ACTIVITY = PACKAGE + "/.MainActivity"


def adb(*args):
    return subprocess.check_output(["adb", "-s", "emulator-5554", *args], text=True)


def records():
    activities = adb("shell", "dumpsys", "activity", "activities")
    return re.findall(r"^\s*\* Hist\s+#\d+: ActivityRecord\{([^\n]*" + re.escape(ACTIVITY) + r"[^\n]*)\}", activities, re.M)


adb("shell", "am", "force-stop", PACKAGE)
adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN",
    "-c", "android.intent.category.LAUNCHER", "-n", ACTIVITY, "--ei", "superjlu.simulatorPort", "18767")
before = records()
assert len(before) == 1, before
adb("shell", "am", "start", "-W", "-a", "android.settings.SETTINGS")
for flags in ("0x08000000", "0x18080000", "0x18000000", "0x10000000"):
    adb("shell", "am", "start", "-W", "-f", flags, "-a", "android.intent.action.VIEW",
        "-c", "android.intent.category.BROWSABLE", "-d", "superjlu://tab/schedule", "--ei", "superjlu.simulatorPort", "18767")
    assert records() == before, (flags, before, records())
print("R3A-1 reused the original ActivityRecord for all four launches")
