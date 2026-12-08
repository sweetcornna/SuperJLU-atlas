#!/usr/bin/env python3
"""Native GTK/WebKit integration with private XDG directories and a private D-Bus session."""
import base64
from configparser import ConfigParser
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from uuid import uuid4

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from keyring.backends.SecretService import Keyring
from secretstorage import dbus_init, get_default_collection, search_items

from mcp_readonly import check_mcp_readonly

exe, output = (Path(arg).resolve() for arg in sys.argv[1:])
output.mkdir(parents=True, exist_ok=True)
config = Path(os.environ['XDG_CONFIG_HOME'])
assert (config.parent / 'private-test-session').is_file()
assert 'DBUS_SESSION_BUS_ADDRESS' in os.environ
subprocess.run([sys.executable, str(Path(__file__).with_name('r5_storage.py')), exe, output], check=True)
subprocess.run([sys.executable, str(Path(__file__).with_name('r6_storage.py')), exe, output], check=True)
subprocess.run([sys.executable, str(Path(__file__).with_name('r7_storage.py')), exe, output], check=True)
subprocess.run([sys.executable, str(Path(__file__).with_name('r9.py')), exe, output / 'r9'], check=True)
check_mcp_readonly(exe)
legacy = config / 'jlu-toolkit'
old_data = config.parent / 'old-data'
(old_data / 'data').mkdir(parents=True)
legacy.symlink_to(old_data, target_is_directory=True)
(legacy / 'data/cache.json').write_text('{"legacy":true}')
(output / 'pick.txt').write_text('pick')
(legacy / 'outside').symlink_to(output / 'pick.txt')
keyring = Keyring()
input_key = os.urandom(32)
keyring.set_password('jlu-toolkit', 'storage-key', base64.b64encode(input_key).decode())
nonce = os.urandom(12)
sealed = b'JLUT1' + nonce + AESGCM(input_key).encrypt(nonce, b'{"from":"Python"}', b'jlu-toolkit:session-jwxt')
(legacy / 'session-jwxt.enc').write_bytes(sealed)

# The external browser is a test-only desktop handler. Its command never opens a URL.
applications = Path(os.environ['XDG_DATA_HOME']) / 'applications'
applications.mkdir(parents=True)
handler = output / 'capture-link'
handler.write_text(f'#!/bin/sh\nprintf "%s\\n" "$1" > "{output / "external.txt"}"\n')
handler.chmod(0o755)
(applications / 'capture.desktop').write_text('[Desktop Entry]\nName=Test browser\nType=Application\n'
    f'Exec={handler} %u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n')
(config / 'mimeapps.list').write_text('[Default Applications]\nx-scheme-handler/http=capture.desktop\n'
                                       'x-scheme-handler/https=capture.desktop\n')


def until(check, label, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(0.05)
    raise RuntimeError(f'Timed out waiting for {label}')


def call(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.STDOUT)


def atlas_item(profile, bus):
    binding = ConfigParser()
    binding.read(profile / 'superjlu-atlas/.store-profile')
    profile_id = binding['Store']['key']
    item, = get_default_collection(bus).search_items({'service': 'superjlu-atlas', 'profile': profile_id})
    return item


def atlas_key(profile):
    with dbus_init() as bus:
        return base64.b64decode(atlas_item(profile, bus).get_secret())


def descendant(pid, command):
    task = Path(f'/proc/{pid}/task')
    for child in {child for file in task.glob('*/children') for child in file.read_text().split()}:
        try:
            name = Path(f'/proc/{child}/comm').read_text().strip()
        except FileNotFoundError:
            continue
        if name == command:
            return int(child)
        if match := descendant(child, command):
            return match
    return None


with (output / 'app.log').open('w') as log, (output / 'mock.log').open('w') as fake_log:
    mock = subprocess.Popen([sys.executable, str(Path(__file__).with_name('mock.py')), str(output)],
                            stdout=fake_log, stderr=fake_log)
    app = None
    try:
        until((output / 'mock-ready').is_file, 'fake desktop and server')
        app = subprocess.Popen([exe, '--testpage'], stdout=log, stderr=log)
        try:
            until(lambda: 'ui.ready' in (output / 'app.log').read_text(), 'ui.ready')
            writer = subprocess.run([exe.with_name('storage-service-test'), '--increment'],
                                    capture_output=True, text=True, timeout=10)
            subprocess.run([exe, '--testpage', 'superjlu://tab/schedule'], check=True, timeout=10)
            mock.send_signal(signal.SIGUSR1)
            until(lambda: (output / 'result.txt').is_file() or app.poll() is not None, 'results', 35)
            if app.poll() is not None:
                raise RuntimeError(f'App exited early with status {app.returncode}\n{(output / "app.log").read_text()}')
        finally:
            subprocess.run(['import', '-window', 'root', str(output / 'hostbridge.png')], check=True)
        results = (output / 'result.txt').read_text()
        print(results, flush=True)
        assert all(row.endswith('✓') for row in results.splitlines())
        assert writer.returncode == 0, writer.stderr
        assert 'PASS Linux HostBridge' in call('xwininfo', '-root', '-tree')
        window = call('xdotool', 'search', '--name', 'PASS Linux HostBridge').splitlines()[0]
        def pixels():
            return subprocess.check_output(['import', '-window', 'root', '-depth', '8', 'rgb:-'])
        before = pixels()
        call('xdotool', 'mousemove', '--window', window, '895', '580', 'click', '3')
        time.sleep(0.2)
        assert pixels() == before
        print('L6 · blank area has no browser context menu')
        assert set((output / 'external-urls.txt').read_text().splitlines()) == {
            'http://127.0.0.1:18123/external' + suffix for suffix in ('', '-main', '-popup')}
        assert not (output / 'unexpected-web-request').exists()
        assert (output / 'export.txt').read_bytes() == b'foo'
        assert (legacy / 'session-jwxt.enc').read_bytes() == sealed
        key = atlas_key(config)
        assert len(key) == 32 and key != input_key
        written = (config / 'superjlu-atlas/store/cross.enc').read_bytes()
        assert written[:5] == b'JLUT1'
        clear = AESGCM(key).decrypt(written[5:17], written[17:], b'jlu-toolkit:cross')
        assert clear[:9] == b'\0' + (1).to_bytes(8, 'little')
        assert json.loads(clear[9:]) == {'text': 'C → Python', 'n': 12}
        old_profile = config.parent / 'old-atlas'
        old_atlas = old_profile / 'superjlu-atlas/store/old-atlas.enc'
        old_atlas.parent.mkdir(parents=True)
        keyring.set_password('superjlu-atlas', 'storage-key', base64.b64encode(key).decode())
        nonce = os.urandom(12)
        old_atlas.write_bytes(b'JLUT1' + nonce + AESGCM(key).encrypt(nonce, b'"previous"', b'jlu-toolkit:old-atlas'))
        subprocess.run([exe.with_name('storage-service-test'), '--read-old-atlas'], timeout=10, check=True,
                       env={**os.environ, 'XDG_CONFIG_HOME': str(old_profile)})
        assert atlas_key(old_profile) == key
        assert keyring.get_password('superjlu-atlas', 'storage-key') == base64.b64encode(key).decode()
        print('v1.3 · existing unversioned Atlas storage starts at rev 1 and binds a key on write')
        print('SecretService: Python → C and C → Python; AES-GCM authenticated both ways')
        with dbus_init() as secret_bus:
            collection = get_default_collection(secret_bus)
            legacy_item, = collection.search_items({'service': 'jlu-toolkit', 'username': 'storage-key'})
            assert legacy_item.get_attributes()['xdg:schema'] == 'org.freedesktop.Secret.Generic'
            assert atlas_item(config, secret_bus).get_attributes()['xdg:schema'] == 'io.github.sweetcornna.SuperJLU.Storage'
        print('L16 · v1 and Atlas Secret Service schema attributes')
        owner, item = (output / 'tray.txt').read_text().split()
        tooltip = call('gdbus', 'call', '--session', '--dest', owner, '--object-path', item,
                       '--method', 'org.freedesktop.DBus.Properties.Get', 'org.kde.StatusNotifierItem', 'ToolTip')
        assert '(24, 24,' in tooltip and '下一节 · 示例课表 · 教室' in tooltip
        menu = call('gdbus', 'call', '--session', '--dest', owner, '--object-path', '/StatusNotifierMenu',
                    '--method', 'com.canonical.dbusmenu.GetLayout', '0', '1', '[]')
        assert '打开 SuperJLU' in menu and '退出' in menu
        notices_path = output / 'notifications.txt'
        until(lambda: notices_path.is_file() and 'AddNotification scheduled' in notices_path.read_text(),
              'scheduled notification')
        notices = notices_path.read_text()
        assert 'AddNotification shown' in notices and 'AddNotification cancelled' not in notices
        print('D-Bus: single-instance deep link, StatusNotifierItem menu and scheduled replacement')
        quit_record = config / 'superjlu-atlas/store/quit-test.enc'
        assert not quit_record.exists()
        call('gdbus', 'call', '--session', '--dest', owner, '--object-path', '/StatusNotifierMenu',
             '--method', 'com.canonical.dbusmenu.Event', '2', 'clicked', "<''>", '0')
        assert app.wait(timeout=10) == 0
        print('L12 · withdraw delivered notifications on quit')
        assert 'RemoveNotification shown' in notices_path.read_text()
        assert 'RemoveNotification scheduled' in notices_path.read_text()
        print('L15 · pause writes are persisted before quit')
        saved = quit_record.read_bytes()
        assert json.loads(AESGCM(key).decrypt(saved[5:17], saved[17:], b'jlu-toolkit:quit-test')[9:]) == {'saved': True}
        before = (output / 'app.log').read_text().count('SuperJLU ui.ready')
        app = subprocess.Popen([exe, '--testpage', '--background'], stdout=log, stderr=log)
        def ready():
            return (output / 'app.log').read_text().count('SuperJLU ui.ready')
        until(lambda: ready() > before, 'background ui.ready')
        visible = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', 'Linux HostBridge'],
                                 capture_output=True, check=False)
        assert not visible.stdout
        web = until(lambda: descendant(app.pid, 'WebKitWebProces'), 'WebKit content process')
        os.kill(web, signal.SIGKILL)
        until(lambda: ready() > before + 1, 'ui.ready after WebKit content process termination')
        assert 'loading the interface again' in (output / 'app.log').read_text()
        print('L7 · hidden instance restored after WebKit content process termination')
        app.terminate()
        app.wait(timeout=10)
        subprocess.run(['dbus-run-session', '--', sys.executable,
                        str(Path(__file__).with_name('no-default-keyring.py')),
                        exe, config.parent / 'startup-keyring'], check=True)
        print('L11 · startup keyring error clears the native cover')
        clear_home = config.parent / 'clear-unreadable'
        clear_env = {**os.environ, 'XDG_CONFIG_HOME': str(clear_home)}
        subprocess.run([exe.with_name('storage-service-test'), '--call', 'store.set', '["core_state", {}]'],
                       env=clear_env, check=True, capture_output=True)
        active = clear_home / 'superjlu-atlas/store/core_state.enc'
        active.write_bytes(b'JLUT1')
        archive = active.parents[1] / f'store-reset-corrupt-{uuid4()}'
        archive.mkdir()
        (archive / 'old.enc').touch()
        with dbus_init() as secret_bus:
            key_path = atlas_item(clear_home, secret_bus).item_path
        (output / 'portal-case').write_text('clear')
        clear_log = output / 'clear.log'
        with clear_log.open('w') as stream:
            app = subprocess.Popen([exe, '--testpage'], env=clear_env, stdout=stream, stderr=stream)
            try:
                line = until(lambda: next((line for line in clear_log.read_text().splitlines()
                    if line.startswith('R6L-5 ')), None), 'unreadable clear')
                assert line.endswith('✓'), line
            finally:
                app.terminate()
                app.wait(timeout=10)
        assert not active.exists() and not archive.exists()
        assert 'AddNotification clear-reminder' not in notices_path.read_text()
        assert 'RemoveNotification clear-delivered' in notices_path.read_text()
        with dbus_init() as secret_bus:
            assert any(item.item_path == key_path for item in get_default_collection(secret_bus).get_all_items())
        print('R6L-5 · clear unreadable archive, invalidate CAS and drop pending reminders')
        for permission, prefix in (('yes', 'R6L-4 '), ('rejected', 'R6L-4 '), ('permission-restored', 'L11-2 ')):
            (output / 'portal-case').write_text(permission)
            portal_log = output / f'portal-{permission}.log'
            with portal_log.open('w') as stream:
                app = subprocess.Popen([exe, '--testpage'], env={**os.environ,
                    'XDG_CONFIG_HOME': str(config.parent / f'portal-{permission}'),
                    'FLATPAK_ID': 'io.github.sweetcornna.SuperJLU'}, stdout=stream, stderr=stream)
                try:
                    line = until(lambda: next((line for line in portal_log.read_text().splitlines()
                        if line.startswith(prefix)), None), f'portal {permission}')
                    assert line.endswith('✓'), line
                    if permission == 'permission-restored':
                        until(lambda: 'AddNotification portal-after-restore' in notices_path.read_text(),
                              'course reminder after restoring portal permission')
                        assert 'AddNotification portal-before-restore' not in notices_path.read_text()
                        print(line, flush=True)
                finally:
                    app.terminate()
                    app.wait(timeout=10)
        (output / 'portal-case').unlink()
        print('R6L-4 · portal delivery at unknown permission and explicit delivery rejection')
        for reason in ('corrupt', 'key-missing'):
            test_config = config.parent / reason
            env = {**os.environ, 'XDG_CONFIG_HOME': str(test_config)}
            subprocess.run([exe.with_name('storage-service-test'), '--call', 'store.set', '["core_state", {}]'],
                           env=env, check=True, capture_output=True)
            state = test_config / 'superjlu-atlas/store/core_state.enc'
            if reason == 'key-missing':
                with dbus_init() as secret_bus:
                    item = atlas_item(test_config, secret_bus)
                    attributes = item.get_attributes()
                    match = {'service': attributes['service'], 'profile': attributes['profile']}
                    item.delete()
                    assert not list(search_items(secret_bus, match)), 'key deletion was not visible'
            else:
                raw = state.read_bytes()
                state.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
            damaged = state.read_bytes()
            probe = state.parents[1] / 'prefs/startup-reset-check.json'
            probe.parent.mkdir()
            probe.write_text('true')
            early_log = output / f'{reason}-early.log'
            with early_log.open('w') as stream:
                started = time.monotonic()
                app = subprocess.Popen([exe, '--testpage'], env=env, stdout=stream, stderr=stream)
                try:
                    def first_reply():
                        for line in early_log.read_text().splitlines():
                            if line.startswith('R5L-3 '):
                                return line
                        if app.poll() is not None:
                            raise RuntimeError(f'{reason}: app exited with status {app.returncode}')

                    line = until(first_reply, f'{reason} first storage reply')
                    assert line == f'R5L-3 before first read reply: {reason}', line
                    assert 'ui.ready' not in early_log.read_text()
                    elapsed = (time.monotonic() - started) * 1000
                finally:
                    app.kill()
                    app.wait(timeout=10)
            print(f'R5L-3 · {reason} delivered before the first read reply ({elapsed:.0f} ms); killed before ui.ready',
                  flush=True)
            with (output / f'{reason}.log').open('w') as reset_log:
                app = subprocess.Popen([exe], env=env, stdout=reset_log, stderr=reset_log)
                try:
                    until(lambda: 'SuperJLU ui.ready' in (output / f'{reason}.log').read_text(), reason)

                    def reset_saved():
                        if not state.exists():
                            return False
                        raw = state.read_bytes()
                        clear = AESGCM(atlas_key(test_config)).decrypt(raw[5:17], raw[17:], b'jlu-toolkit:core_state')
                        binding = ConfigParser()
                        binding.read(state.parents[1] / '.store-profile')
                        archive = json.loads(clear[9:])
                        return archive.get('storageReset', {}).get('reason') == reason and (
                            archive.get('legacyMigrationBlocked') and not binding.getboolean('Store', 'pending'))

                    until(reset_saved, f'{reason} persisted by the real UI core and acknowledged')
                    archived, = state.parents[1].glob(f'store-reset-{reason}-*/core_state.enc')
                    assert archived.read_bytes() == damaged
                    print(f'R5L-3 · {reason} survives process death and is acknowledged after ui.ready')
                finally:
                    app.terminate()
                    app.wait(timeout=10)
    finally:
        if app and app.poll() is None:
            app.terminate()
            app.wait(timeout=10)
        mock.terminate()
        mock.wait(timeout=10)
