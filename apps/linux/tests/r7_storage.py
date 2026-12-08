"""R7 regressions through native storage calls and another process's file monitor."""
from configparser import ConfigParser
import json
import os
import selectors
import signal
import subprocess
from uuid import uuid4

from r5_storage import call, config, helper, reset_profile, result, spawn


def archive(profile):
    path = profile / 'superjlu-atlas' / f'store-reset-corrupt-{uuid4()}'
    path.mkdir()
    (path / 'sample.enc').touch()
    return path


def bad_metadata():
    for field in ('key', 'generation', 'unparseable'):
        profile = config / f'r7-bad-{field}'
        call(profile, 'clearAll')
        call(profile, 'set', 'core_state', {'private': True})
        old = call(profile, 'getVersioned', 'core_state')['value']['rev']
        path = profile / 'superjlu-atlas/.store-profile'
        binding = ConfigParser()
        binding.read(path)
        if field == 'unparseable':
            path.write_bytes(b'\x00[Store')
        else:
            binding['Store'][field] = 'invalid'
            with path.open('w') as stream:
                binding.write(stream)
        old_archive = archive(profile)
        # An unusable Secret Service must not prevent clear.
        bus = os.environ['DBUS_SESSION_BUS_ADDRESS']
        try:
            os.environ['DBUS_SESSION_BUS_ADDRESS'] = f'unix:path={profile}/no-service'
            call(profile, 'clearAll')
        finally:
            os.environ['DBUS_SESSION_BUS_ADDRESS'] = bus
        current = call(profile, 'getVersioned', 'core_state')['value']
        assert current['value'] is None and current['rev'] > old and not old_archive.exists()
        assert call(profile, 'compareAndSet', 'core_state', old, 'stale')['value'] is None


def resume_seen():
    profile = config / 'r7-watch-clear'
    call(profile, 'set', 'core_state', {})
    blocked = archive(profile)
    blocked.chmod(0o500)
    with subprocess.Popen([helper, '--watch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          bufsize=0, env={**os.environ, 'XDG_CONFIG_HOME': str(profile)}) as observer:
        def line():
            with selectors.DefaultSelector() as select:
                select.register(observer.stdout, selectors.EVENT_READ)
                assert select.select(5), 'missing storeChanged'
            return observer.stdout.readline().strip()

        try:
            # The initial scan can emit a change before the observer is ready.
            data = line()
            while data != b'watching':
                data = line()
            reply = result(spawn(profile, 'clearAll'))
            assert reply['errorCode'] == 7 and blocked.exists(), reply
            binding = ConfigParser()
            root = blocked.parent
            binding.read(root / '.store-clearing')
            pending_generation = binding['Store']['generation']
            # Drain the intent and active-directory events before allowing a same-generation resume.
            assert json.loads(line())['type'] == 'storeChanged'
            observer.stdin.write(b'drain\n')
            while line() != b'drained':
                pass
            blocked.chmod(0o700)
            call(profile, 'clearAll')
            binding.read(root / '.store-profile')
            assert binding['Store']['generation'] == pending_generation
            assert json.loads(line()) == {'type': 'storeChanged', 'names': ['core_state']}
        finally:
            if blocked.exists():
                blocked.chmod(0o700)
            observer.terminate()


def expired_archive():
    profile = config / 'r7-expired'
    call(profile, 'set', 'core_state', {})
    expired = archive(profile)
    expired.chmod(0o500)
    # Inject the passage of 30 days in the native test executable only.
    temp = profile / 'superjlu-atlas/store/.unused.enc.ABC123'
    temp.touch()
    os.environ['SUPERJLU_TEST_EXPIRE_ARCHIVES'] = '1'
    try:
        call(profile, 'set', 'core_state', {'saved': True})
        assert expired.exists()
        expired.chmod(0o700)
        call(profile, 'set', 'core_state', {'saved': 'again'})
        assert call(profile, 'get', 'core_state')['value'] == {'saved': 'again'}
        assert not expired.exists()
        call(profile, 'ready')
        assert not temp.exists()
    finally:
        del os.environ['SUPERJLU_TEST_EXPIRE_ARCHIVES']
        if expired.exists():
            expired.chmod(0o700)


def crash(profile, step, op, *args):
    env = {**os.environ, 'XDG_CONFIG_HOME': str(profile), 'SUPERJLU_TEST_STORAGE_CRASH': step}
    command = [helper, '--call', f'store.{op}', json.dumps(args)]
    assert subprocess.run(command, env=env, timeout=10).returncode == -signal.SIGKILL, step


def high_water_checksum():
    profile = config / 'r7-generation-checksum'
    call(profile, 'clearAll')
    path = profile / 'superjlu-atlas/.store-generation'
    counter = path.read_bytes()
    revision = call(profile, 'getVersioned', 'core_state')['value']['rev']
    for index in range(len(counter)):
        corrupt = bytearray(counter)
        corrupt[index] ^= 128
        path.write_bytes(corrupt)
        assert result(spawn(profile, 'clearAll'))['errorCode'] == 7
        assert call(profile, 'getVersioned', 'core_state')['value']['rev'] == revision
    path.write_bytes(counter)
    call(profile, 'clearAll')
    assert call(profile, 'getVersioned', 'core_state')['value']['rev'] > revision


def interrupted_cleanup():
    for step in ('clear-intent', 'active-entry', '.store-widget', '.store-reminders', 'archive-entry'):
        profile = config / f'r7-clear-{step}'
        call(profile, 'set', 'core_state', {'private': True})
        old = call(profile, 'getVersioned', 'core_state')['value']['rev']
        root = profile / 'superjlu-atlas'
        for op, value in [('widget.publish', {'v': 2}), ('notify.schedule', [])]:
            env = {**os.environ, 'XDG_CONFIG_HOME': str(profile)}
            reply = json.loads(subprocess.check_output([helper, '--call', op, json.dumps([value, old])], env=env))
            assert reply['error'] is None, reply
        removed = archive(profile)
        crash(profile, step, 'clearAll')
        new = call(profile, 'getVersioned', 'core_state')['value']
        assert new['value'] is None and new['rev'] > old, new
        assert not any(path.exists() for path in (removed, root / 'store', root / '.store-clearing',
                     root / '.store-widget', root / '.store-reminders'))
        assert call(profile, 'compareAndSet', 'core_state', old, 'stale')['value'] is None
        for op, value in [('widget.publish', {'v': 2}), ('notify.schedule', [])]:
            reply = json.loads(subprocess.check_output([helper, '--call', op, json.dumps([value, old])], env=env))
            assert reply['errorCode'] == 10, reply

    for step in ('quarantine-intent', 'quarantine-moved'):
        profile = config / f'r7-{step}'
        old_record = reset_profile(profile)
        sealed = old_record.read_bytes()
        crash(profile, step, 'getVersioned', 'sample')
        result = call(profile, 'getVersioned', 'sample')
        assert result['reset'] == 'corrupt' and result['value']['value'] is None, result
        quarantined, = old_record.parents[1].glob('store-reset-corrupt-*/sample.enc')
        assert quarantined.read_bytes() == sealed and not old_record.exists()

    for step in ('forget-intent', 'forget-committed', 'archive-entry'):
        profile = config / f'r7-forget-{step}'
        call(profile, 'set', 'core_state', {})
        call(profile, 'set', 'example', 'kept')
        old = call(profile, 'getVersioned', 'example')['value']['rev']
        archived = archive(profile)
        crash(profile, step, 'set', 'core_state', {'forgotten': ['account']})
        abandoned = step == 'forget-intent'
        current = call(profile, 'get', 'core_state')['value']
        assert current == ({} if abandoned else {'forgotten': ['account']}), current
        assert archived.exists() == abandoned
        assert call(profile, 'getVersioned', 'example')['value'] == {
            'value': 'kept', 'rev': old if abandoned else old + (1 << 40)}


if __name__ == '__main__':
    import sys

    checks = {'3': bad_metadata, '4': resume_seen, '6': expired_archive, '9': high_water_checksum, '10': interrupted_cleanup}
    failed = []
    for issue in sys.argv[3:] or checks:
        label = {'9': 'S9 checksum', '10': 'S10 process interruption'}.get(issue, f'R7L-{issue}')
        try:
            checks[issue]()
            print(f'{label} passed', flush=True)
        except AssertionError as error:
            failed.append(label)
            print(f'{label} failed: {error}', flush=True)
    assert not failed, failed
