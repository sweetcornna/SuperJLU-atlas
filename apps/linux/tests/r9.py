"""Exercise GNOME AppImage notifications and plan replacement across a restart."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import urlopen

from online import running, until


def notices(output):
    log = output / 'notifications.txt'
    return log.read_text().splitlines() if log.exists() else []


def gnome(exe, output, env):
    (output / 'portal-case').write_text('r9-gnome')
    log = output / 'app.log'
    with log.open('w') as stream, running(exe, '--testpage', '--background',
            env={**env, 'APPIMAGE': str(output / 'SuperJLU.AppImage')}, stdout=stream, stderr=stream):
        until(lambda: notices(output), 'GNOME Shell rejects the unknown app ID')
        assert notices(output)[0] == 'INVALID_APP gnome-course'
        until(lambda: 'Notify GNOME course' in notices(output), 'freedesktop delivery after INVALID_APP', 5)
        with urlopen('http://127.0.0.1:18123/notice-click', timeout=2):
            pass
        until(lambda: 'L9-1 ' in log.read_text(), 'notification click opens the timetable')
        assert next(line for line in log.read_text().splitlines() if line.startswith('L9-1 ')).endswith('✓'), log.read_text()
        assert notices(output) == ['INVALID_APP gnome-course', 'Notify GNOME course', 'CloseNotification 42']
        print('L9-1 · GTK 拒绝后投递一次，点击打开课表，取消计划时撤回')


def replace(exe, output, env):
    (output / 'portal-case').write_text('r9-reopen')
    helper = exe.with_name('storage-service-test')

    def schedule(*items):
        reply = subprocess.check_output([helper, '--call', 'notify.schedule', json.dumps([items])], env=env, text=True)
        assert json.loads(reply)['error'] is None, reply
        return json.loads(reply)['value']

    def iso(seconds):
        return datetime.fromtimestamp(seconds, timezone.utc).isoformat()

    def reminder(id, at, end):
        return {'id': id, 'title': id, 'at': iso(at), 'expiresAt': iso(end)}

    now = time.time()
    delivered = reminder('already-delivered', now + 1.5, now + 60)
    late = reminder('pending-while-closed', now + 4, now + 60)
    removed = reminder('removed-while-closed', now + 4, now + 60)
    expired = reminder('ended-while-closed', now + 4, now + 5)
    unseen = reminder('never-registered', now + 4, now + 60)
    schedule(delivered, late, removed, expired)
    log = output / 'app.log'
    with log.open('w') as stream, running(exe, '--testpage', '--background', env=env, stdout=stream, stderr=stream):
        until(lambda: notices(output) == ['AddNotification already-delivered'], 'first reminder before closing')
    time.sleep(max(0, now + 5.1 - time.time()))
    future = reminder('new-future', time.time() + 2, now + 60)
    coverage = schedule(delivered, late, expired, unseen, future)
    assert coverage == {'coveredThrough': future['at'], 'scheduled': 2, 'remaining': 0}, coverage
    assert notices(output) == ['AddNotification already-delivered'], notices(output)
    with log.open('a') as stream, running(exe, '--testpage', '--background', env=env, stdout=stream, stderr=stream):
        until(lambda: 'AddNotification pending-while-closed' in notices(output), 'persisted reminder after restart')
        until(lambda: 'AddNotification new-future' in notices(output), 'replacement future reminder')
        schedule(delivered, late, unseen, future)
        adds = ['AddNotification already-delivered', 'AddNotification pending-while-closed', 'AddNotification new-future']
        assert notices(output) == adds, notices(output)
        schedule(late, future)
        assert notices(output) == [*adds, 'RemoveNotification already-delivered'], notices(output)
        schedule()
        assert notices(output)[:4] == [*adds, 'RemoveNotification already-delivered'], notices(output)
        assert sorted(notices(output)[4:]) == ['RemoveNotification new-future', 'RemoveNotification pending-while-closed']
        print('S16 · 重启补发持久待发提醒，跳过已送达、过期和未登记项，按原 ID 保留和撤回')


if __name__ == '__main__':
    exe, output = (Path(arg).resolve() for arg in sys.argv[1:3])
    cases = {'gnome': (gnome, ['--gnome-appimage']), 's16': (replace, [])}
    for case in sys.argv[3:] or cases:
        check, flags = cases[case]
        folder = output / case
        folder.mkdir(parents=True, exist_ok=True)
        env = {**os.environ, 'XDG_CONFIG_HOME': str(Path(os.environ['XDG_CONFIG_HOME']) / f'r9-{case}')}
        with running(sys.executable, Path(__file__).with_name('mock.py'), folder, '--fast-tray', *flags):
            until((folder / 'mock-ready').is_file, 'private desktop services')
            check(exe, folder, env)
