import sys
from pathlib import Path
from xml.etree import ElementTree as ET

NS = "{http://schemas.android.com/apk/res/android}"
root = ET.parse(sys.argv[1]).getroot()
receiver, = [
    r for r in root.findall("./application/receiver")
    if r.attrib[NS + "name"].endswith(".WidgetReceiver")
]
assert receiver.attrib.get(NS + "exported") == "false", "plat-7.3-1: WidgetReceiver is public"
actions = {a.attrib[NS + "name"] for a in receiver.findall("./intent-filter/action")}
assert {
    "android.intent.action.BOOT_COMPLETED", "android.intent.action.TIME_SET",
    "android.intent.action.TIMEZONE_CHANGED", "android.intent.action.LOCALE_CHANGED",
    "android.intent.action.MY_PACKAGE_REPLACED",
} <= actions
for widget in root.findall("./application/receiver/meta-data"):
    resource = widget.attrib[NS + "resource"]
    info = Path(sys.argv[1]).parent / "res" / (resource[1:] + ".xml")
    assert int(ET.parse(info).getroot().attrib[NS + "updatePeriodMillis"]) == 1800000
print("Widget manifest OK")
