#!/usr/bin/env python3
import http.server
import gzip
import os
from pathlib import Path
import signal
import sys
import threading
import time

from gi.repository import Gio, GLib

root = Path(sys.argv[1]).resolve()
fast_tray = '--fast-tray' in sys.argv[2:]
gnome_appimage = '--gnome-appimage' in sys.argv[2:]
freedesktop = 'org.freedesktop.Notifications'
freedesktop_path = '/org/freedesktop/Notifications'

class HTTP(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    cache_requests = 0

    def send(self, status, headers, body=b''):
        self.send_response_only(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def do_GET(self):
        if self.path == '/redirect':
            self.send(302, [('X-Test-A', 'one'), ('Set-Cookie', 'one=1'),
                            ('Location', '/unexpected'), ('Set-Cookie', 'two=2'), ('X-Test-B', 'two')])
        elif self.path == '/cookie':
            self.send(200, [], self.headers.get('Cookie', '').encode())
        elif self.path == '/cache':
            type(self).cache_requests += 1
            self.send(200, [('Cache-Control', 'max-age=3600')], str(self.cache_requests).encode())
        elif self.path == '/slow':
            time.sleep(0.6)
            self.send(200, [])
        elif self.path.startswith('/gzip/'):
            size = int(self.path.rsplit('/', 1)[1])
            self.send(200, [('Content-Encoding', 'gzip')], gzip.compress(b'x' * size))
        elif self.path in ('/fs-update', '/fs-clean'):
            store = Path(os.environ['XDG_CONFIG_HOME']) / 'superjlu-atlas/store'
            if self.path == '/fs-update':
                pending = store / '.filesystem.tmp'
                pending.write_bytes(b'test-only file, never opened by the bridge')
                pending.rename(store / 'filesystem.enc')
            else:
                (store / 'filesystem.enc').unlink()
            self.send(200, [])
        elif self.path == '/portal-case':
            case = root / 'portal-case'
            self.send(200, [], case.read_bytes() if case.exists() else b'')
        elif self.path == '/notice-click':
            bus.emit_signal(None, freedesktop_path, freedesktop, 'ActionInvoked', GLib.Variant('(us)', (42, 'default')))
            self.send(200, [])
        elif self.path == '/tray':
            owner, item = (root / 'tray.txt').read_text().split()
            value = bus.call_sync(owner, item, 'org.freedesktop.DBus.Properties', 'Get',
                GLib.Variant('(ss)', ('org.kde.StatusNotifierItem', 'ToolTip')), None,
                Gio.DBusCallFlags.NONE, 2000, None)
            self.send(200, [], str(value).encode())
        elif self.path in ('/tray-restart', '/tray-start'):
            args = GLib.Variant('(su)', ('org.kde.StatusNotifierWatcher', 0)) if self.path == '/tray-start' else \
                GLib.Variant('(s)', ('org.kde.StatusNotifierWatcher',))
            bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                'RequestName' if self.path == '/tray-start' else 'ReleaseName', args, None,
                Gio.DBusCallFlags.NONE, 2000, None)
            self.send(200, [])
        elif self.path.startswith('/external'):
            (root / 'unexpected-web-request').write_text(self.path)
            self.send(200, [])
        else:
            self.send(404, [])

    do_HEAD = do_GET

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        if self.path == '/result':
            (root / 'result.tmp').write_bytes(body)
            (root / 'result.tmp').rename(root / 'result.txt')
        elif self.path == '/portal-allow':
            (root / 'portal-case').write_text('yes')
        self.send(200, [], body)

    def log_message(self, *args):
        pass

bus = Gio.bus_get_sync(Gio.BusType.SESSION)
portal = '/org/freedesktop/portal/desktop'
counts = {'OpenFile': 0, 'SaveFile': 0}
interfaces = '''<node>
<interface name="org.kde.StatusNotifierWatcher">
<method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
</interface>
<interface name="org.gtk.Notifications">
<method name="AddNotification"><arg type="s" direction="in"/><arg type="s" direction="in"/>
<arg type="a{sv}" direction="in"/></method>
<method name="RemoveNotification"><arg type="s" direction="in"/><arg type="s" direction="in"/></method>
</interface>
<interface name="org.freedesktop.Notifications">
<method name="Notify"><arg type="s" direction="in"/><arg type="u" direction="in"/>
<arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/>
<arg type="as" direction="in"/><arg type="a{sv}" direction="in"/><arg type="i" direction="in"/>
<arg type="u" direction="out"/></method>
<method name="CloseNotification"><arg type="u" direction="in"/></method>
<signal name="ActionInvoked"><arg type="u"/><arg type="s"/></signal>
</interface>
<interface name="org.freedesktop.impl.portal.PermissionStore">
<method name="Lookup"><arg type="s" direction="in"/><arg type="s" direction="in"/>
<arg type="a{sas}" direction="out"/><arg type="v" direction="out"/></method>
</interface>
<interface name="org.freedesktop.portal.Notification">
<property name="version" type="u" access="read"/>
<method name="AddNotification"><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="RemoveNotification"><arg type="s" direction="in"/></method>
</interface>
<interface name="org.freedesktop.portal.ProxyResolver">
<method name="Lookup"><arg type="s" direction="in"/><arg type="as" direction="out"/></method>
</interface>
<interface name="org.freedesktop.portal.NetworkMonitor">
<property name="version" type="u" access="read"/>
<method name="GetAvailable"><arg type="b" direction="out"/></method>
<method name="GetMetered"><arg type="b" direction="out"/></method>
<method name="GetConnectivity"><arg type="u" direction="out"/></method>
<method name="GetStatus"><arg type="a{sv}" direction="out"/></method>
</interface>
<interface name="org.freedesktop.portal.Settings">
<method name="Read"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
<signal name="SettingChanged"><arg type="s"/><arg type="s"/><arg type="v"/></signal>
</interface>
<interface name="org.freedesktop.portal.OpenURI">
<property name="version" type="u" access="read"/>
<method name="OpenURI"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/><arg type="o" direction="out"/></method>
</interface>
<interface name="org.freedesktop.portal.FileChooser">
<property name="version" type="u" access="read"/>
<method name="OpenFile"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/><arg type="o" direction="out"/></method>
<method name="SaveFile"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/><arg type="o" direction="out"/></method>
</interface>
</node>'''

def invoke(connection, sender, path, interface, method, args, invocation):
    if method == 'RegisterStatusNotifierItem':
        (root / 'tray.txt').write_text(f'{sender} {args[0]}\n')
        if fast_tray:
            invocation.return_value(None)
            return
        def finish_register():
            invocation.return_value(None)
            return False
        GLib.timeout_add(1200, finish_register)
    elif interface == 'org.freedesktop.impl.portal.PermissionStore':
        assert args.unpack() == ('notifications', 'notification')
        permission = (root / 'portal-case').read_text()
        entries = {} if permission in ('unknown', 'rejected') else {'io.github.sweetcornna.SuperJLU': [permission]}
        invocation.return_value(GLib.Variant('(a{sas}v)', (entries, GLib.Variant('y', 0))))
    elif interface == freedesktop:
        with (root / 'notifications.txt').open('a') as log:
            if method == 'Notify':
                assert args[5][0] == 'default', args.unpack()
                log.write(f'Notify {args[3]}\n')
            else:
                log.write(f'CloseNotification {args[0]}\n')
        invocation.return_value(GLib.Variant('(u)', (42,)) if method == 'Notify' else None)
    elif method in ('AddNotification', 'RemoveNotification'):
        case = root / 'portal-case'
        if gnome_appimage and interface == 'org.gtk.Notifications' and method == 'AddNotification':
            with (root / 'notifications.txt').open('a') as log:
                log.write(f'INVALID_APP {args[1]}\n')
            invocation.return_dbus_error('org.gtk.Notifications.Error.InvalidApp', 'Unknown application')
            return
        if method == 'AddNotification' and case.exists() and case.read_text() in (
                'no', 'rejected', 'scheduled-rejected', 'permission-restored'):
            invocation.return_dbus_error('org.freedesktop.portal.Error.NotAllowed', 'Notifications disabled')
            return
        with (root / 'notifications.txt').open('a') as log:
            key = args[0] if interface == 'org.freedesktop.portal.Notification' else args[1]
            log.write(f'{method} {key}\n')
        invocation.return_value(None)
    elif method == 'Lookup':
        invocation.return_value(GLib.Variant('(as)', (['direct://'],)))
    elif method == 'GetAvailable':
        invocation.return_value(GLib.Variant('(b)', (True,)))
    elif method == 'GetMetered':
        invocation.return_value(GLib.Variant('(b)', (False,)))
    elif method == 'GetConnectivity':
        invocation.return_value(GLib.Variant('(u)', (4,)))
    elif method == 'GetStatus':
        invocation.return_value(GLib.Variant('(a{sv})', ({'available': GLib.Variant('b', True),
            'metered': GLib.Variant('b', False), 'connectivity': GLib.Variant('u', 4)},)))
    elif method == 'Read':
        invocation.return_value(GLib.Variant('(v)', (GLib.Variant('u', 1),)))
    elif method in counts or method == 'OpenURI':
        if method == 'OpenURI':
            (root / 'external.txt').write_text(args[1] + '\n')
            with (root / 'external-urls.txt').open('a') as log:
                log.write(args[1] + '\n')
        else:
            counts[method] += 1
        options = args[2]
        token = options['handle_token']
        request = f'{portal}/request/{sender[1:].replace(".", "_")}/{token}'
        invocation.return_value(GLib.Variant('(o)', (request,)))
        cancelled = counts.get(method) == (2 if method == 'SaveFile' else 3)
        selection = root / ('export.txt' if method == 'SaveFile' else 'pick.txt')
        items = {} if method == 'OpenURI' else {'uris': GLib.Variant('as', [] if cancelled else [selection.as_uri()])}
        def respond():
            connection.emit_signal(sender, request, 'org.freedesktop.portal.Request', 'Response',
                                   GLib.Variant('(ua{sv})', (1 if cancelled else 0, items)))
            return False
        GLib.idle_add(respond)

def prop(*args):
    return GLib.Variant('u', 4)

for iface in Gio.DBusNodeInfo.new_for_xml(interfaces).interfaces:
    if iface.name == 'org.kde.StatusNotifierWatcher':
        name, path = iface.name, '/StatusNotifierWatcher'
    elif iface.name == 'org.freedesktop.impl.portal.PermissionStore':
        name, path = iface.name, '/org/freedesktop/impl/portal/PermissionStore'
    elif iface.name == 'org.gtk.Notifications':
        name, path = iface.name, '/org/gtk/Notifications'
    elif iface.name == freedesktop:
        if not gnome_appimage:
            continue
        name, path = freedesktop, freedesktop_path
    else:
        name, path = ('org.freedesktop.portal.Desktop' if iface.name.endswith('.Settings') else None), portal
    bus.register_object(path, iface, invoke, prop, None)
    if name:
        bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
            GLib.Variant('(su)', (name, 0)), None, Gio.DBusCallFlags.NONE, -1, None)

server = http.server.ThreadingHTTPServer(('127.0.0.1', 18123), HTTP)
threading.Thread(target=server.serve_forever, daemon=True).start()
(root / 'mock-ready').touch()

def change_theme():
    bus.emit_signal(None, portal, 'org.freedesktop.portal.Settings', 'SettingChanged',
        GLib.Variant('(ssv)', ('org.freedesktop.appearance', 'color-scheme', GLib.Variant('u', 2))))
    return False

GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, change_theme)
GLib.MainLoop().run()
