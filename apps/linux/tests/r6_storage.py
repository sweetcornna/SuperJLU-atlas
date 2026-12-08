"""Linux R6 regressions using a private GNOME Keyring and real file monitors."""
import base64
from configparser import ConfigParser
import json
import os
import select
import subprocess
from uuid import uuid4

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from jeepney import DBusAddress, new_method_call
from secretstorage import Collection, dbus_init, get_collection_by_alias, get_default_collection

from r5_storage import call, config, helper, result, spawn


ATTRS = {'service': 'superjlu-atlas', 'username': 'storage-key'}
SERVICE = DBusAddress('/org/freedesktop/secrets', 'org.freedesktop.secrets',
                      'org.freedesktop.Secret.Service')


def fixture(profile, key):
    record = profile / 'superjlu-atlas/store/sample.enc'
    record.parent.mkdir(parents=True)
    nonce = os.urandom(12)
    record.write_bytes(b'JLUT1' + nonce + AESGCM(key).encrypt(nonce, b'"previous"', b'jlu-toolkit:sample'))
    return record


def old_key(collection, key):
    return collection.create_item('R6 legacy fixture', ATTRS, base64.b64encode(key), replace=False,
                                  content_type='text/plain')


def unbound_wrong_key():
    profile = config / 'r6-wrong-key'
    record = fixture(profile, os.urandom(32))
    before = record.read_bytes()
    with dbus_init() as bus:
        item = old_key(get_default_collection(bus), os.urandom(32))
        try:
            reply = result(spawn(profile, 'get', 'sample'))
            assert reply['errorCode'] == 8 and reply['reset'] is None, reply
            assert record.read_bytes() == before and not list(record.parents[1].glob('store-reset-*'))
        finally:
            item.delete()


def two_old_keys():
    profile = config / 'r6-two-keys'
    key = os.urandom(32)
    fixture(profile, key)
    with dbus_init() as bus:
        persistent = get_default_collection(bus)
        other = get_collection_by_alias(bus, 'session')
        unrelated = old_key(other, os.urandom(32))
        matching = old_key(persistent, key)
        try:
            assert call(profile, 'getVersioned', 'sample')['value'] == {'value': 'previous', 'rev': 1}
            assert call(profile, 'compareAndSet', 'sample', 1, 'migrated')['value'] == 2
            assert call(profile, 'get', 'sample')['value'] == 'migrated'
            assert matching.get_secret() == base64.b64encode(key) and unrelated.get_secret()
        finally:
            matching.delete()
            unrelated.delete()


def persistent_binding():
    profile = config / 'r6-persistent'
    key = os.urandom(32)
    record = fixture(profile, key)
    with dbus_init() as bus:
        original, = bus.send_and_get_reply(new_method_call(SERVICE, 'ReadAlias', 's', ('default',))).body
        session_path, = bus.send_and_get_reply(new_method_call(SERVICE, 'ReadAlias', 's', ('session',))).body
        persistent, session = Collection(bus, original), Collection(bus, session_path)
        item = old_key(persistent, key)

        def alias(path):
            reply = bus.send_and_get_reply(new_method_call(SERVICE, 'SetAlias', 'so', ('default', path)))
            assert not reply.body, reply.body

        alias(session.collection_path)
        try:
            call(profile, 'set', 'other', 'first write')
            fresh = config / 'r6-persistent-new'
            call(fresh, 'set', 'sample', 'new')
            for root in (record.parents[1], fresh / 'superjlu-atlas'):
                binding = ConfigParser()
                binding.read(root / '.store-profile')
                assert binding['Store']['collection'] == persistent.collection_path, dict(binding['Store'])
                attrs = {'profile': binding['Store']['key']}
                saved, = persistent.search_items(attrs)
                assert not list(session.search_items(attrs))
                if root == record.parents[1]:
                    sealed = record.read_bytes()
                    assert AESGCM(base64.b64decode(saved.get_secret())).decrypt(
                        sealed[5:17], sealed[17:], b'jlu-toolkit:sample') == b'"previous"'
            assert item.get_secret() == base64.b64encode(key)
        finally:
            alias(persistent.collection_path)
            item.delete()


def interrupted_forget():
    profile = config / 'r6-forget'
    call(profile, 'set', 'core_state', {})
    root = profile / 'superjlu-atlas'
    archive = root / f'store-reset-corrupt-{uuid4()}'
    archive.mkdir()
    (archive / 'cache.enc').touch()
    next_state = {'forgotten': ['test-account']}
    archive.chmod(0o500)
    try:
        reply = result(spawn(profile, 'set', 'core_state', next_state))
        assert reply['errorCode'] == 7 and archive.is_dir(), reply
        binding = ConfigParser()
        binding.read(root / '.store-profile')
        assert binding.has_option('Store', 'prune')
    finally:
        archive.chmod(0o700)
    assert call(profile, 'get', 'core_state')['value'] == next_state
    assert not archive.exists()
    binding = ConfigParser()
    binding.read(root / '.store-profile')
    assert not binding.has_option('Store', 'prune')
    archive.mkdir()
    # A process stopped after writing the intent but before replacing core_state.
    binding['Store']['prune'] = '0' * 64
    with (root / '.store-profile').open('w') as stream:
        binding.write(stream)
    assert call(profile, 'get', 'core_state')['value'] == next_state
    assert archive.is_dir()


def expect_change(profile, name, write):
    with subprocess.Popen([helper, '--watch'], text=True, stdout=subprocess.PIPE,
                          env={**os.environ, 'XDG_CONFIG_HOME': str(profile)}) as observer:
        try:
            assert select.select([observer.stdout], [], [], 5)[0]
            assert observer.stdout.readline().strip() == 'watching'
            write()
            assert select.select([observer.stdout], [], [], 8)[0], 'missing storeChanged'
            assert json.loads(observer.stdout.readline()) == {'type': 'storeChanged', 'names': [name]}
        finally:
            observer.terminate()


def empty_clear_seen():
    profile = config / 'r6-empty-clear'
    profile.mkdir()
    expect_change(profile, 'core_state', lambda: call(profile, 'clearAll'))


def first_write_seen():
    profile = config / 'r6-missing-root' / 'deep' / 'config'
    assert not profile.exists()
    store = profile / 'superjlu-atlas/store'
    env = {**os.environ, 'XDG_CONFIG_HOME': str(profile), 'SUPERJLU_TEST_WATCH_ATTACH': str(store)}
    with subprocess.Popen([helper, '--watch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          bufsize=0, env=env) as observer:
        def line():
            assert select.select([observer.stdout], [], [], 5)[0], 'missing monitor signal'
            return observer.stdout.readline().strip()

        try:
            assert line() == b'watching'
            store.mkdir(parents=True)
            assert line() == b'reattaching'
            call(profile, 'set', 'sample', 'first')
            observer.stdin.write(b'+')
            assert json.loads(line()) == {'type': 'storeChanged', 'names': ['sample']}
        finally:
            observer.terminate()


if __name__ == '__main__':
    import sys

    checks = {1: unbound_wrong_key, 2: two_old_keys, 3: persistent_binding, 5: empty_clear_seen,
              6: interrupted_forget, 8: first_write_seen}
    for issue in map(int, sys.argv[3:]) if sys.argv[3:] else checks:
        checks[issue]()
        print(f'R6L-{issue} passed', flush=True)
