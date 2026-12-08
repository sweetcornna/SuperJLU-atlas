#!/usr/bin/env python3
"""Expose a Secret Service with no default collection on a private bus."""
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
    assert args.unpack() == ('default',)
    invocation.return_value(GLib.Variant('(o)', ('/',)))


def collections(*args):
    return GLib.Variant('ao', [])


bus.register_object(path, service.interfaces[0], read_alias, collections, None)
bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
    GLib.Variant('(su)', (name, 0)), None, Gio.DBusCallFlags.NONE, -1, None)
loop = GLib.MainLoop()
child = Gio.Subprocess.new([sys.argv[1], '--no-default'], Gio.SubprocessFlags.NONE)
child.wait_async(None, lambda process, result: (process.wait_finish(result), loop.quit()))
loop.run()
raise SystemExit(0 if child.get_successful() else 1)
