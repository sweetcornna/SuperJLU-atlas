"""R5L-3: exercise the first read and acknowledge the recovery in the real UI."""
import base64
from configparser import ConfigParser
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from secretstorage import dbus_init, get_default_collection, search_items

from online import running


def atlas_item(config, bus):
    binding = ConfigParser()
    binding.read(config / 'superjlu-atlas/.store-profile')
    profile_id = binding['Store']['key']
    item, = get_default_collection(bus).search_items({'service': 'superjlu-atlas', 'profile': profile_id})
    return item


def atlas_key(config):
    with dbus_init() as bus:
        return base64.b64decode(atlas_item(config, bus).get_secret())


def check_storage_reset(exe, output):
    from acceptance import Atspi, click_named, find, nodes, wait_for

    config = Path(os.environ['XDG_CONFIG_HOME'])
    assert (config.parent / 'private-test-session').is_file()
    Atspi.init()
    for reason in ('corrupt', 'key-missing'):
        test_config = config.parent / reason
        env = {**os.environ, 'XDG_CONFIG_HOME': str(test_config)}
        seed = subprocess.check_output([exe.with_name('storage-service-test'), '--call',
                                        'store.set', '["core_state", {}]'], env=env)
        assert json.loads(seed)['error'] is None, seed
        store = test_config / 'superjlu-atlas'
        state = store / 'store/core_state.enc'
        if reason == 'key-missing':
            with dbus_init() as bus:
                item = atlas_item(test_config, bus)
                attrs = item.get_attributes()
                item.delete()
                assert not list(search_items(bus, {'service': attrs['service'], 'profile': attrs['profile']}))
        else:
            raw = state.read_bytes()
            state.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
        damaged = state.read_bytes()
        probe = store / 'prefs/startup-reset-check.json'
        probe.parent.mkdir()
        probe.write_text('true')

        early_log = output / f'{reason}-early.log'
        started = time.monotonic()
        with early_log.open('w') as stream, running(exe, '--testpage', env=env, stdout=stream, stderr=stream) as app:
            line = wait_for(lambda: next((line for line in early_log.read_text().splitlines()
                                          if line.startswith('R5L-3 ')), None), f'{reason} first storage reply')
            assert line == f'R5L-3 before first read reply: {reason}', line
            assert 'ui.ready' not in early_log.read_text()
            elapsed = (time.monotonic() - started) * 1000
            app.kill()
        print(f'R5L-3 · {reason} delivered before the first read reply ({elapsed:.0f} ms); killed before ui.ready',
              flush=True)

        reset_log = output / f'{reason}.log'
        env['GTK_A11Y'] = 'atspi'
        with reset_log.open('w') as stream, running(exe, env=env, stdout=stream, stderr=stream):
            wait_for(lambda: 'SuperJLU ui.ready' in reset_log.read_text(), f'{reason} startup')
            doc = wait_for(lambda: find(Atspi.get_desktop(0), role=Atspi.Role.DOCUMENT_WEB), 'WebKit document')

            def notice_visible():
                return any('本机数据无法解密，已重置，请重新登录' in Atspi.Text.get_text(node, 0, -1)
                           for node in nodes(doc) if 'Text' in node.get_interfaces() and
                           node.get_state_set().contains(Atspi.StateType.SHOWING))

            wait_for(notice_visible, f'{reason} recovery notice')

            def archive():
                if not state.exists():
                    return {}
                raw = state.read_bytes()
                clear = AESGCM(atlas_key(test_config)).decrypt(raw[5:17], raw[17:], b'jlu-toolkit:core_state')
                return json.loads(clear[9:])

            def native_ack():
                binding = ConfigParser()
                binding.read(store / '.store-profile')
                return binding['Store']['reason'] == reason and not binding.getboolean('Store', 'pending')

            wait_for(lambda: archive().get('storageReset', {}).get('reason') == reason and native_ack(),
                     f'{reason} persisted by the core and acknowledged by the host')
            click_named(doc, '重新登录', Atspi.Role.PUSH_BUTTON)

            def notice_ack():
                saved = archive()
                return saved.get('storageResetAcknowledged') and 'storageReset' not in saved

            wait_for(notice_ack, f'{reason} recovery notice acknowledged')
            archived, = store.glob(f'store-reset-{reason}-*/core_state.enc')
            assert archived.read_bytes() == damaged
        print(f'R5L-3 · {reason} survives restart, shows the recovery notice and records both acknowledgements',
              flush=True)


if __name__ == '__main__':
    check_storage_reset(*(Path(arg).resolve() for arg in sys.argv[1:]))
