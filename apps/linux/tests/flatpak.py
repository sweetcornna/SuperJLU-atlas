"""Run the notification test page through the installed Flatpak's session bus proxy."""
import os
from pathlib import Path
import subprocess
import sys
import time

from online import running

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


def launch(profile, log, *args):
    return running(*run, f'--filesystem={exe}:ro', '--command=sh',
                   f'--filesystem={profile}:rw', f'--env=SUPERJLU_TEST_PROFILE={profile}',
                   f'--env=SUPERJLU_SIMULATOR_BASE={os.environ["SUPERJLU_SIMULATOR_BASE"]}',
                   *args, app, '-c', 'export XDG_CONFIG_HOME="$SUPERJLU_TEST_PROFILE"; exec "$@"',
                   'sh', exe, '--testpage', stdout=log, stderr=log)


def report(log, prefix):
    return wait_for(lambda: next((line for line in log.read_text().splitlines() if line.startswith(prefix)), None))


case = output / 'portal-case'
case.write_text('yes')
with subprocess.Popen([sys.executable, Path(__file__).with_name('mock.py'), output, '--fast-tray']) as mock:
    try:
        wait_for((output / 'mock-ready').is_file)
        assert "'yes'" in subprocess.check_output(lookup, text=True, timeout=15)
        blocked = subprocess.run([*run, '--command=gdbus', app, *lookup[1:]],
            capture_output=True, text=True, timeout=15)
        assert blocked.returncode and private_store in blocked.stdout, blocked
        for scenario in ('yes', 'rejected', 'scheduled-rejected'):
            case.write_text(scenario)
            log = output / f'flatpak-{scenario}.log'
            profile = output / f'profile-{scenario}'
            profile.mkdir()
            with log.open('w') as stream, launch(profile, stream):
                line = report(log, 'R6L-4 ')
                assert line.endswith('✓'), line
                assert 'AddNotification' in log.read_text()
                assert private_store not in log.read_text()
                print(f'Flatpak {scenario} · {line}')
        notices = (output / 'notifications.txt').read_text().splitlines()
        assert notices == ['AddNotification portal-test', 'AddNotification portal-scheduled'], notices

        points = ('clear-intent', 'active-entry', 'notification-withdrawn', '.store-notification-ids')
        for delivered, point in enumerate(points, 1):
            profile = output / f'profile-{point}'
            profile.mkdir()
            case.write_text('crash-clear')
            log = output / f'flatpak-crash-{point}.log'
            with log.open('w') as stream, launch(profile, stream,
                    f'--env=SUPERJLU_TEST_STORAGE_CRASH={point}') as child:
                assert child.wait(timeout=10) != 0
                notices = (output / 'notifications.txt').read_text().splitlines()
                assert notices.count('AddNotification crash-delivered') == delivered, notices
                assert notices.count('AddNotification crash-delivered-now') == delivered, notices
                assert (profile / 'superjlu-atlas/.store-clearing').exists(), log.read_text()
            case.write_text('resume-clear')
            log = output / f'flatpak-resume-{point}.log'
            with log.open('w') as stream, launch(profile, stream):
                line = report(log, 'R7L-5 ')
                assert line.endswith('✓'), line
                notices = (output / 'notifications.txt').read_text().splitlines()
                assert notices.count('RemoveNotification crash-delivered') >= delivered, notices
                assert notices.count('RemoveNotification crash-delivered-now') == delivered, notices
                assert not (profile / 'superjlu-atlas/.store-clearing').exists()
                print(f'Flatpak {point} · {line}')

        profile = output / 'profile-plan'
        profile.mkdir()
        for step in ('persist-plan', 'resume-plan'):
            case.write_text(step)
            log = output / f'{step}.log'
            with log.open('w') as stream, launch(profile, stream) as child:
                assert report(log, 'S8 ').endswith('✓')
                if step == 'resume-plan':
                    notices = output / 'notifications.txt'
                    wait_for(lambda: 'AddNotification restarted-reminder' in notices.read_text())
                    print('Flatpak S8 · 持久计划在无关写入和进程重启后继续投递')
    finally:
        mock.terminate()
