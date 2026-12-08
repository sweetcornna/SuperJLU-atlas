"""R5 storage regressions on the real bridge and a private Secret Service."""
from configparser import ConfigParser
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

from secretstorage import dbus_init, get_collection_by_alias, get_default_collection
from jeepney import DBusAddress, new_method_call

exe = Path(sys.argv[1]).resolve()
config = Path(os.environ['XDG_CONFIG_HOME'])
assert (config.parent / 'private-test-session').is_file()
helper = exe.with_name('storage-service-test')


def spawn(profile, op, *args):
    return subprocess.Popen([helper, '--call', f'store.{op}', json.dumps(args)], text=True,
                            stdout=subprocess.PIPE, env={**os.environ, 'XDG_CONFIG_HOME': str(profile)})


def result(process):
    out, _ = process.communicate(timeout=15)
    assert process.returncode == 0, out
    return json.loads(out)


def call(profile, op, *args):
    reply = result(spawn(profile, op, *args))
    assert reply['error'] is None, reply
    return reply


def seed(profile):
    call(profile, 'set', 'sample', 'first')
    return profile / 'superjlu-atlas/store/sample.enc'


def separate_keys():
    first, second = (config / name for name in ('first', 'second'))
    a = spawn(first, 'set', 'sample', 'A')
    b = spawn(second, 'set', 'sample', 'B')
    for child in (a, b):
        assert result(child)['error'] is None
    with dbus_init() as bus:
        items = list(get_default_collection(bus).search_items({'service': 'superjlu-atlas'}))
        assert len({item.get_attributes().get('profile') for item in items} - {None}) == 2
        assert len({item.get_secret() for item in items}) == 2
    assert call(first, 'get', 'sample')['value'] == 'A'
    assert call(second, 'get', 'sample')['value'] == 'B'


def switch_default():
    profile = config / 'default-switch'
    record = seed(profile)
    with dbus_init() as bus:
        service = DBusAddress('/org/freedesktop/secrets', 'org.freedesktop.secrets', 'org.freedesktop.Secret.Service')
        original, = bus.send_and_get_reply(new_method_call(service, 'ReadAlias', 's', ('default',))).body
        other, = bus.send_and_get_reply(new_method_call(service, 'ReadAlias', 's', ('session',))).body
        if other == '/':
            other = get_collection_by_alias(bus, 'session').collection_path

        def set_default(collection):
            response = bus.send_and_get_reply(new_method_call(service, 'SetAlias', 'so', ('default', collection)))
            assert not response.body, response.body

        set_default(other)
        try:
            assert call(profile, 'get', 'sample')['value'] == 'first'
            assert record.is_file()
        finally:
            set_default(original)


def reset_profile(profile):
    record = seed(profile)
    clear = record.read_bytes()
    record.write_bytes(clear[:-1] + bytes([clear[-1] ^ 1]))
    return record


def persist_reset():
    profile = config / 'persistent-reset'
    reset_profile(profile)
    for op, args in [('getVersioned', ('sample',)), ('list', ()), ('get', ('sample',))]:
        assert call(profile, op, *args)['reset'] == 'corrupt', op
    assert len(list((profile / 'superjlu-atlas').glob('store-reset-corrupt-*'))) == 1


def avoid_reused_revision():
    profile = config / 'cas-reset'
    old_missing = call(profile, 'getVersioned', 'absent')['value']['rev']
    record = reset_profile(profile)
    assert call(profile, 'get', 'sample')['reset'] == 'corrupt'
    assert call(profile, 'compareAndSet', 'absent', old_missing, 'stale')['value'] is None
    call(profile, 'set', 'sample', 'second')
    assert call(profile, 'compareAndSet', 'sample', 1, 'stale')['value'] is None
    assert call(profile, 'get', 'sample')['value'] == 'second'
    assert not record.with_name('absent.enc').exists()


def list_snapshot():
    profile = config / 'list-lock'
    record = seed(profile)
    with (record.parents[1] / '.store-lock').open('rb') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        reader = spawn(profile, 'list')
        try:
            reader.wait(timeout=0.4)
        except subprocess.TimeoutExpired:
            pass
        else:
            raise AssertionError('list finished while writer held the exclusive lock')
    assert result(reader)['value'] == ['sample']


def uncertain_key():
    profile = config / 'unbound'
    record = profile / 'superjlu-atlas/store/sample.enc'
    record.parent.mkdir(parents=True)
    ciphertext = b'JLUT1' + bytes(28)
    record.write_bytes(ciphertext)
    response = result(spawn(profile, 'get', 'sample'))
    assert '恢复并解锁' in response['error'], response
    assert record.read_bytes() == ciphertext
    assert not list(record.parents[1].glob('store-reset-*'))


def complete_pending_move_and_forget():
    profile = config / 'interrupted'
    record = seed(profile)
    root = record.parents[1]
    # Simulate a process stopping after writing the reset intent, before rename().
    binding = ConfigParser()
    quarantine = str(uuid4())
    binding['Store'] = {'generation': '1', 'reason': 'corrupt', 'pending': 'true', 'quarantine': quarantine}
    with (root / '.store-profile').open('w') as stream:
        binding.write(stream)
    ciphertext = record.read_bytes()
    observed = call(profile, 'getVersioned', 'sample')
    assert observed['reset'] == 'corrupt' and observed['value']['value'] is None
    archive = root / f'store-reset-corrupt-{quarantine}'
    assert (archive / record.name).read_bytes() == ciphertext
    call(profile, 'set', 'core_state', {'legacyMigrationBlocked': True, 'storageReset': {'reason': 'corrupt'}})
    call(profile, 'set', 'core_state', {'legacyMigrationBlocked': True})
    assert call(profile, 'get', 'core_state')['reset'] is None
    assert archive.is_dir()
    elsewhere = root / 'untouched'
    elsewhere.mkdir()
    (elsewhere / 'keep').touch()
    (archive / 'linked').symlink_to(elsewhere, target_is_directory=True)
    call(profile, 'set', 'core_state', {'legacyMigrationBlocked': True, 'forgotten': ['test-account']})
    assert not archive.exists()
    assert (elsewhere / 'keep').is_file()
    archive.mkdir()
    call(profile, 'delete', 'core_state')
    assert not archive.exists()


if __name__ == '__main__':
    failed = []
    for issue, check in [(1, separate_keys), (2, switch_default), (3, persist_reset),
                         (4, avoid_reused_revision), (6, list_snapshot)]:
        try:
            check()
            print(f'R5L-{issue} passed', flush=True)
        except AssertionError as error:
            print(f'R5L-{issue} failed: {error}', flush=True)
            failed.append(issue)
    assert not failed, failed
    uncertain_key()
    complete_pending_move_and_forget()
    print('S1/S4/S5 · unbound key retained, interrupted reset completed, dismiss acknowledged and forget/delete purged archive')
