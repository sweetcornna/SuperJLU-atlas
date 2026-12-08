"""Drive the real startup error page through AT-SPI and X11."""
import os
from pathlib import Path
import sys
import subprocess

from acceptance import Atspi, click, click_named, find, nodes, point, wait_for, xdo
from online import running
from r5_storage import call, config


Atspi.init()
exe, output = map(Path, sys.argv[1:3])
exe = exe.resolve()
for scenario in ('truncated', 'missing-key'):
    profile = config / scenario
    if scenario == 'truncated':
        call(profile, 'set', 'core_state', {})
    store = profile / 'superjlu-atlas/store'
    store.mkdir(parents=True, exist_ok=True)
    record = store / 'core_state.enc'
    record.write_bytes(b'JLUT1' + (bytes(28) if scenario == 'missing-key' else b''))
    log_path = output / f'{scenario}.log'
    env = {**os.environ, 'XDG_CONFIG_HOME': str(profile), 'GTK_A11Y': 'atspi'}
    with log_path.open('w') as log, running(exe, env=env, stdout=log, stderr=log):
        wait_for(lambda: 'SuperJLU ui.failed init' in log_path.read_text(), '正式启动失败页')
        window = xdo('search', '--onlyvisible', '--name', '^SuperJLU$').splitlines()[0]
        xdo('windowfocus', window)
        doc = wait_for(lambda: find(Atspi.get_desktop(0), role=Atspi.Role.DOCUMENT_WEB), 'WebKit 文档')
        click_named(doc, '重置本地数据', Atspi.Role.PUSH_BUTTON, prefix=True)
        click_named(doc, '确认重置', Atspi.Role.PUSH_BUTTON)
        wait_for(lambda: 'SuperJLU ui.ready ' in log_path.read_text(), '重置后正式首屏')
        after = call(profile, 'getVersioned', 'core_state')['value']
        assert after['rev'] >= (1 << 40) and (not record.exists() or record.stat().st_size > 34), after
    print(f'R7L-1 / S14 {scenario}: 确认重置后正常启动', flush=True)


case = output / 'portal-case'
case.write_text('unknown')
with running(sys.executable, Path(__file__).with_name('mock.py'), output, '--fast-tray'):
    wait_for((output / 'mock-ready').is_file, '测试通知门户')
    profile = config / 'r7-formal-reminder'
    env = {**os.environ, 'XDG_CONFIG_HOME': str(profile), 'GTK_A11Y': 'atspi',
           'FLATPAK_ID': 'io.github.sweetcornna.SuperJLU', 'GSETTINGS_BACKEND': 'keyfile'}
    setting = ['gsettings', 'set', 'org.gnome.desktop.interface', 'text-scaling-factor']
    subprocess.run([*setting, '1.25'], env=env, check=True)
    log_path = output / 'formal-reminder.log'
    with log_path.open('w') as log, running(exe, env=env, stdout=log, stderr=log):
        wait_for(lambda: 'SuperJLU ui.ready ' in log_path.read_text(), '正式首屏')
        window = xdo('search', '--onlyvisible', '--name', '^SuperJLU$').splitlines()[0]
        xdo('windowfocus', window)
        doc = wait_for(lambda: find(Atspi.get_desktop(0), role=Atspi.Role.DOCUMENT_WEB), 'WebKit 文档')
        more = lambda: find(doc, '更多 Ctrl+', Atspi.Role.PUSH_BUTTON, prefix=True)
        before = wait_for(more, '更多标签').get_extents(Atspi.CoordType.SCREEN).height
        subprocess.run([*setting, '1.8'], env=env, check=True)
        wait_for(lambda: more().get_extents(Atspi.CoordType.SCREEN).height > before, '正式界面随系统字号放大')
        click_named(doc, '更多 Ctrl+', Atspi.Role.PUSH_BUTTON, prefix=True)
        try:
            row = wait_for(lambda: find(doc, '上课提醒', Atspi.Role.PUSH_BUTTON, prefix=True, showing=False),
                           '上课提醒设置')
        except AssertionError:
            (output / 'more-accessible.txt').write_text('\n'.join(
                f'{n.get_role_name()} {n.get_name()}' for n in nodes(doc)))
            raise
        row.scroll_to(Atspi.ScrollType.ANYWHERE)
        click(point(row))
        click_named(doc, '提前 10 分钟', prefix=True)
        wait_for(lambda: (call(profile, 'get', 'core_state')['value'] or {})
                 .get('active', {}).get('prefs', {}).get('classReminderMinutes') == 10, '提醒设置已存盘')
    print('R7L-2 · 正式更多页保存权限未知时的提醒，系统字号实时生效', flush=True)

    profile = config / 'r7-stale-timer'
    case.write_text('delivery-fence')
    env = {**os.environ, 'XDG_CONFIG_HOME': str(profile), 'SUPERJLU_TEST_STALE_PUBLICATIONS': '1'}
    log_path = output / 'delivery-fence.log'
    with log_path.open('w') as log, running(exe, '--testpage', env=env, stdout=log, stderr=log):
        wait_for(lambda: 'S13 · queue a reminder and tray change ✓' in log_path.read_text(), '待投递提醒')
        owner, path = (output / 'tray.txt').read_text().split()
        def tooltip():
            return subprocess.check_output(['gdbus', 'call', '--session', '--dest', owner,
                '--object-path', path, '--method', 'org.freedesktop.DBus.Properties.Get',
                'org.kde.StatusNotifierItem', 'ToolTip'], text=True)
        assert '示例课表' in tooltip()
        call(profile, 'clearAll')
        assert '示例课表' in tooltip()
        wait_for(lambda: '示例课表' not in tooltip(), '到点后拒绝旧托盘快照')
        notices = output / 'notifications.txt'
        assert not notices.exists() or 'AddNotification stale-timer' not in notices.read_text()
    print('S13 · 外部清理后，计时器拒绝旧提醒与旧托盘快照', flush=True)
