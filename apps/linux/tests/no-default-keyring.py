#!/usr/bin/env python3
"""Expose a Secret Service with no default collection on a private bus."""
import os
from pathlib import Path
import sys

from gi.repository import Gio, GLib

name = 'org.freedesktop.secrets'
path = '/org/freedesktop/secrets'
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
service = Gio.DBusNodeInfo.new_for_xml('''<node><interface name="org.freedesktop.Secret.Service">
    <property name="Collections" type="ao" access="read"/>
    <method name="ReadAlias">
      <arg type="s" direction="in"/><arg type="o" direction="out"/>
    </method>
  </interface></node>''')


def read_alias(connection, sender, path, iface, method, args, invocation):
    assert args.unpack()[0] in ('default', 'login', 'session')
    invocation.return_value(GLib.Variant('(o)', ('/',)))


def collections(*args):
    return GLib.Variant('ao', [])


bus.register_object(path, service.interfaces[0], read_alias, collections, None)
bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
    GLib.Variant('(su)', (name, 0)), None, Gio.DBusCallFlags.NONE, -1, None)
loop = GLib.MainLoop()
if len(sys.argv) == 2:
    child = Gio.Subprocess.new([sys.argv[1], '--no-default'], Gio.SubprocessFlags.NONE)
    child.wait_async(None, lambda process, result: (process.wait_finish(result), loop.quit()))
    loop.run()
    raise SystemExit(0 if child.get_successful() else 1)

config = Path(sys.argv[2])
record = config / 'superjlu-atlas/store/core_state.enc'
record.parent.mkdir(parents=True)
record.write_bytes(b'JLUT1' + bytes(28))
os.environ['XDG_CONFIG_HOME'] = str(config)
child = Gio.Subprocess.new([sys.argv[1]], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE)
stream = Gio.DataInputStream.new(child.get_stdout_pipe())
shown = False


def read_line(source, result):
    global shown
    line, _ = source.read_line_finish_utf8(result)
    if line is None or 'SuperJLU ui.failed init crypto' in line:
        shown = line is not None
        loop.quit()
    else:
        print(line)
        source.read_line_async(GLib.PRIORITY_DEFAULT, None, read_line)


stream.read_line_async(GLib.PRIORITY_DEFAULT, None, read_line)
GLib.timeout_add_seconds(12, lambda: (loop.quit(), False)[1])
loop.run()
child.force_exit()
child.wait()
assert shown, 'The native cover hid the startup keyring error'
