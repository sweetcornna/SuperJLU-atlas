"""Run the notification test page through the installed Flatpak's session bus proxy."""
import os
from pathlib import Path
import subprocess
import sys
import time

exe, output = (Path(arg).resolve() for arg in sys.argv[1:])
app = 'io.github.sweetcornna.SuperJLU'
run = ['flatpak', 'run', '--user', '--log-session-bus', '--die-with-parent']
private_store = 'org.freedesktop.impl.portal.PermissionStore'
lookup = ['gdbus', 'call', '--session', '--dest', private_store,
    '--object-path', '/org/freedesktop/impl/portal/PermissionStore',
    '--method', private_store + '.Lookup', 'notifications', 'notification']


def wait_for(check):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if value := check():
            return value
        time.sleep(0.05)
    raise AssertionError('No Flatpak test result')


case = output / 'portal-case'
case.write_text('yes')
with subprocess.Popen([sys.executable, Path(__file__).with_name('mock.py'), output, '--fast-tray']) as mock:
    try:
        wait_for((output / 'mock-ready').is_file)
        assert "'yes'" in subprocess.check_output(lookup, text=True, timeout=15)
        blocked = subprocess.run([*run, '--command=gdbus', app, *lookup[1:]],
            capture_output=True, text=True, timeout=15)
        assert blocked.returncode and private_store in blocked.stdout, blocked
        for scenario in ('yes', 'rejected'):
            case.write_text(scenario)
            log = output / f'flatpak-{scenario}.log'
            with log.open('w') as stream, subprocess.Popen([
                *run, f'--filesystem={exe}:ro', f'--command={exe}',
                '--env=XDG_CONFIG_HOME=/tmp/superjlu-r6-config',
                f'--env=SUPERJLU_SIMULATOR_BASE={os.environ["SUPERJLU_SIMULATOR_BASE"]}',
                app, '--testpage',
            ], stdout=stream, stderr=stream) as child:
                try:
                    line = wait_for(lambda: next((line for line in log.read_text().splitlines()
                        if line.startswith('R6L-4 ')), None))
                    assert line.endswith('✓'), line
                    assert 'AddNotification' in log.read_text()
                    assert private_store not in log.read_text()
                    print(f'Flatpak {scenario} · {line}')
                finally:
                    child.terminate()
                    child.wait(timeout=10)
        notices = (output / 'notifications.txt').read_text().splitlines()
        assert notices == ['AddNotification portal-test', 'AddNotification portal-scheduled'], notices
    finally:
        mock.terminate()
