"""Exercise delayed class reminders and AppImage replacement in a private desktop."""
import os
from pathlib import Path
import re
import shlex
import signal
import subprocess
import sys
import time

from acceptance import Atspi, find, wait_for
from online import running


def check_wake(exe, output):
    (output / 'portal-case').write_text('r8-wake')
    log = output / 'wake.log'
    with log.open('w') as stream, running(exe, '--testpage', '--background', stdout=stream, stderr=stream) as app:
        ready = wait_for(lambda: re.search(r'^L8-1 (\d+) ✓$', log.read_text(), re.M), '课前提醒已登记')
        end = int(ready[1]) / 1000
        assert time.time() < end - 1
        app.send_signal(signal.SIGSTOP)
        try:
            time.sleep(max(0, end + 0.1 - time.time()))
        finally:
            app.send_signal(signal.SIGCONT)
        resumed = time.monotonic()
        log_path = output / 'notifications.txt'
        wait_for(log_path.is_file, '唤醒后发出提醒')
        wait_for(lambda: 'AddNotification class-ongoing' in log_path.read_text(), '仍在上课的提醒')
        elapsed = (time.monotonic() - resumed) * 1000
        wait_for(lambda: 'AddNotification class-future' in log_path.read_text(), '下一节课的提醒')
        delivered = log_path.read_text().splitlines()
        assert delivered == ['AddNotification class-ongoing', 'AddNotification class-future'], delivered
        print(f'L8-1 · 已下课跳过，仍在上课和未来课次照常提醒，唤醒至首条提醒 {elapsed:.1f} ms')


def check_autostart(exe, output):
    config = Path(os.environ['XDG_CONFIG_HOME'])
    entry = config / 'autostart/io.github.sweetcornna.SuperJLU.desktop'
    started = output / 'appimage-args'
    env = {**os.environ, 'GTK_A11Y': 'atspi'}
    desktop = Atspi.get_desktop(0)
    button = Atspi.Role.PUSH_BUTTON
    old = output / 'SuperJLU 旧版.AppImage'
    new = output / 'SuperJLU 新版.AppImage'
    for image in (old, new):
        image.write_text(f'#!/bin/sh\nprintf "%s\\n" "$@" > {shlex.quote(str(started))}\n'
                         f'export APPIMAGE="$0"\nexec {shlex.quote(str(exe))} "$@"\n')
        image.chmod(0o755)

    def enable(image):
        began = time.monotonic()
        alternative = ('开启登录时启动', '关闭登录时启动')
        control = wait_for(lambda: find(desktop, alternative[0], button) or find(desktop, alternative[1], button),
                           '后台设置的登录时启动按钮')
        assert control.get_name() == alternative[0], control.get_name()
        assert Atspi.Action.do_action(control, 0)
        def installed():
            text = entry.read_text() if entry.exists() else ''
            return f'Exec="{image}" --background' in text and 'Hidden=true' not in text
        wait_for(installed, '写入当前 AppImage')
        return (time.monotonic() - began) * 1000

    with (output / 'autostart.log').open('w') as log:
        with running(old, '--settings', stdout=log, stderr=log, env=env):
            enable(old)
            with entry.open('a') as file:
                file.write('Hidden=true\n')
            subprocess.run([exe, '--settings'], env=env, check=True, timeout=10)
            enable(old)
            print('L9-2 · 后台设置识别 Xfce 关闭的条目，重新开启后去掉 Hidden=true')
        old.rename(old.with_suffix('.old'))
        with running(new, '--settings', stdout=log, stderr=log, env=env):
            elapsed = enable(new)
            subprocess.run(['gio', 'launch', entry], env=env, check=True, timeout=10)
            wait_for(lambda: started.read_text().strip() == '--background', '登录启动命令')
            new.chmod(0o644)
            subprocess.run([exe, '--settings'], env=env, check=True, timeout=10)
            wait_for(lambda: find(desktop, '开启登录时启动', button), '目标失去执行权限后显示关闭')
            print(f'L8-2 · 移走旧包和移除执行权限均显示关闭，新包重新登记并可启动，重登记 {elapsed:.1f} ms')


if __name__ == '__main__':
    exe, output = (Path(arg).resolve() for arg in sys.argv[1:])
    with running(sys.executable, Path(__file__).with_name('mock.py'), output, '--fast-tray'):
        wait_for((output / 'mock-ready').is_file, '私有桌面通知服务')
        check_wake(exe, output)
    Atspi.init()
    check_autostart(exe, output)
