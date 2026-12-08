#!/usr/bin/env python3
"""Drive the installed GTK window through X11, using AT-SPI to observe it."""
import contextlib
import json
import os
from pathlib import Path
import re
import select
import statistics
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import urlopen

import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi, GLib
from online import control, running


PAGES = dict(schedule='课表', grades='成绩', exams='考试', academic='学业',
             rooms='教室', notices='通知', more='更多')


def wait_for(check, description, seconds=15):
    deadline = time.monotonic() + seconds
    context = GLib.MainContext.default()
    while time.monotonic() < deadline:
        while context.pending():
            context.iteration(False)
        value = check()
        if value:
            return value
        time.sleep(.01)
    raise AssertionError(f'未观察到 {description}')


def nodes(root):
    queue = [root]
    for node in queue:
        yield node
        try:
            for i in range(node.get_child_count()):
                child = node.get_child_at_index(i)
                if child:
                    queue.append(child)
        except GLib.Error:
            # WebKit replaces accessible nodes as the login dialog and pages change.
            continue


def find(root, name=None, role=None, prefix=False, showing=True):
    for node in nodes(root):
        try:
            if role is not None and node.get_role() != role:
                continue
            if name is not None:
                label = node.get_name() or ''
                if not (label.startswith(name) if prefix else label == name):
                    continue
            if not showing or node.get_state_set().contains(Atspi.StateType.SHOWING):
                return node
        except GLib.Error:
            continue
    return None


def point(node):
    bounds = node.get_extents(Atspi.CoordType.SCREEN)
    assert bounds.width > 0 and bounds.height > 0, node.get_name()
    return (str(bounds.x + bounds.width // 2), str(bounds.y + bounds.height // 2))


def xdo(*args):
    return subprocess.check_output(['xdotool', *args], text=True).strip()


def click(where):
    xdo('mousemove', *where, 'click', '--delay', '0', '1')


def click_named(doc, name, role=None, prefix=False):
    node = wait_for(lambda: find(doc, name, role, prefix), name)
    click(point(node))


def type_into(doc, name, text):
    role = Atspi.Role.PASSWORD_TEXT if name == '密码' else Atspi.Role.ENTRY
    def field_with(state):
        field = find(doc, name, role, prefix=True)
        return field if field and field.get_state_set().contains(state) else None
    field = wait_for(lambda: field_with(Atspi.StateType.ENABLED), name + '可用')
    if not field.get_state_set().contains(Atspi.StateType.FOCUSED):
        click(point(field))
    field = wait_for(lambda: field_with(Atspi.StateType.FOCUSED), name + '获得焦点')
    subprocess.run(['xclip', '-selection', 'clipboard', '-in'], input=text, text=True, check=True)
    xdo('key', '--clearmodifiers', 'ctrl+v')
    wait_for(lambda: len(Atspi.Text.get_text(field, 0, -1)) == len(text), name + '已填写')


def descendants(pid):
    queue = [pid]
    for pid in queue:
        yield pid
        children = {int(child) for file in Path(f'/proc/{pid}/task').glob('*/children')
                    if file.exists() for child in file.read_text().split()}
        queue.extend(children - set(queue))


def sandbox(pid):
    processes = list(descendants(pid))
    main_label = Path(f'/proc/{pid}/attr/current').read_text().strip()
    web = next(p for p in processes if Path(f'/proc/{p}/comm').read_text().startswith('WebKitWebProces'))
    status = Path(f'/proc/{web}/status').read_text()
    namespaces = re.search(r'^NSpid:\s*(.+)$', status, re.M)[1].split()
    assert main_label.startswith('superjlu') and len(namespaces) > 1, (main_label, namespaces)
    assert re.search(r'^Seccomp:\s*2$', status, re.M), status
    return {'apparmor': main_label, 'web_nspid_levels': len(namespaces), 'web_seccomp': 2}


def steady_pss(pid):
    return sum(int(re.search(r'^Pss:\s+(\d+) kB$', Path(f'/proc/{p}/smaps_rollup').read_text(), re.M)[1])
               for p in descendants(pid))


def set_theme(doc, name):
    click_named(doc, '外观：', Atspi.Role.PUSH_BUTTON, prefix=True)
    click_named(doc, name)
    wait_for(lambda: find(doc, '外观：' + name, Atspi.Role.PUSH_BUTTON), name)


def login(doc, base):
    click_named(doc, '登录并同步', Atspi.Role.PUSH_BUTTON)
    type_into(doc, '账号', 'simstu')
    type_into(doc, '密码', 'Sim-Passw0rd!')
    click_named(doc, '登录', Atspi.Role.PUSH_BUTTON)

    def code():
        try:
            return control(base, 'wechat-code?username=simstu')['code']
        except HTTPError as error:
            if error.code != 404:
                raise
            return None

    type_into(doc, '微信验证码', wait_for(code, '自动识别图形码并发送微信码'))
    click_named(doc, '完成登录', Atspi.Role.PUSH_BUTTON)
    wait_for(lambda: find(doc, '已同步', Atspi.Role.PUSH_BUTTON, prefix=True), '自动同步完成')


def pages(doc, window, shots=None, theme=None):
    if theme:
        set_theme(doc, '浅色' if theme == 'light' else '深色')
    buttons = {key: point(wait_for(lambda: find(doc, f'{name} Ctrl+',
                          Atspi.Role.PUSH_BUTTON, prefix=True), name)) for key, name in PAGES.items()}
    order = list(PAGES) if shots else [*list(PAGES)[1:], 'schedule']
    timings = []
    for key in order:
        started = time.perf_counter()
        click(buttons[key])
        wait_for(lambda: find(doc, PAGES[key]), PAGES[key])
        timings.append((time.perf_counter() - started) * 1000)
        if shots:
            if key == 'rooms':
                wait_for(lambda: find(doc, '空教室查询条件'), '教室筛选条件加载完成')
            time.sleep(.08)
            subprocess.run(['import', '-window', window, str(shots / f'{theme}-{key}.png')], check=True)
    return sum(timings)


def rpc(mcp, ident, method, params=None):
    mcp.stdin.write(json.dumps({'jsonrpc': '2.0', 'id': ident, 'method': method,
                               **({'params': params} if params else {})}) + '\n')
    mcp.stdin.flush()
    assert select.select([mcp.stdout], [], [], 10)[0], method
    result = json.loads(mcp.stdout.readline())
    assert result['id'] == ident and 'result' in result, result
    return result['result']


def concurrent(doc, exe, env):
    names = [f'cas-acceptance-{i}' for i in range(5)]
    click_named(doc, '外观：', Atspi.Role.PUSH_BUTTON, prefix=True)
    light = point(wait_for(lambda: find(doc, '浅色'), '浅色选项'))
    with contextlib.ExitStack() as stack:
        writers = [stack.enter_context(running(exe, 'oa', 'subscribe', 'add', '-k', name, '--json', env=env,
                                               stdout=subprocess.PIPE, text=True)) for name in names]
        click(light)
        for writer in writers:
            stdout, _ = writer.communicate(timeout=10)
            assert writer.returncode == 0, stdout
    saved = json.loads(subprocess.check_output([exe, 'oa', 'subscribe', 'list', '--json'], env=env))
    assert {row['keyword'] for row in saved} == set(names), saved
    click_named(doc, '通知 Ctrl+', Atspi.Role.PUSH_BUTTON, prefix=True)
    click_named(doc, '频道与订阅', Atspi.Role.PUSH_BUTTON)
    click_named(doc, '关键词订阅（5）')
    for name in names:
        wait_for(lambda: find(doc, '取消订阅 ' + name, Atspi.Role.PUSH_BUTTON, showing=False), name)
    wait_for(lambda: find(doc, '外观：浅色', Atspi.Role.PUSH_BUTTON), 'GUI 的浅色设置')
    print('GUI 与五个 CLI 同时修改 core_state，GUI 收到订阅变更，五条写入全部保留', flush=True)


def late_tray(doc):
    click_named(doc, '更多 Ctrl+', Atspi.Role.PUSH_BUTTON, prefix=True)
    row = lambda: find(doc, '托盘与常驻入口', Atspi.Role.PUSH_BUTTON, prefix=True, showing=False)
    wait_for(row, '托盘入口')
    with urlopen('http://127.0.0.1:18123/tray-restart', timeout=2):
        wait_for(lambda: not row(), '托盘消失后 UI 隐藏入口')
    with urlopen('http://127.0.0.1:18123/tray-start', timeout=2):
        wait_for(row, '托盘重新注册后 UI 恢复入口')
    print('L8 · 实际「更多」页面随托盘退出和重新注册更新', flush=True)


def run(exe, output, count):
    shots = output / 'shots'
    shots.mkdir(exist_ok=True)
    sim_src = Path(__file__).resolve().parents[3] / 'packages/sim/src/cli.ts'
    desktop = Atspi.get_desktop(0)
    with (output / 'sim.log').open('w') as sim_log, (output / 'dbus.log').open('w') as dbus_log, \
         running('node', sim_src, '--no-https', '--rtt', '30', '--vpn-rtt', '80',
                 stdout=subprocess.PIPE, stderr=sim_log, text=True) as sim, \
         running(sys.executable, Path(__file__).with_name('mock.py'), output, '--fast-tray', stdout=dbus_log, stderr=dbus_log):
        assert select.select([sim.stdout], [], [], 10)[0], 'simulator did not start'
        base = json.loads(sim.stdout.readline())['baseUrl']
        wait_for((output / 'mock-ready').is_file, '私有桌面 D-Bus')
        trials = []
        for i in range(1, count + 1):
            control(base, 'reset?state=1', b'')
            trial = output / f'trial-{i}'
            trial.mkdir()
            logfile = trial / 'app.log'
            env = {**os.environ, 'XDG_CONFIG_HOME': str(Path(os.environ['XDG_CONFIG_HOME']) / str(i)),
                   'GTK_A11Y': 'atspi', 'SUPERJLU_SIMULATOR_BASE': base}
            with logfile.open('w') as log, contextlib.ExitStack() as stack:
                mcp = None
                if i == 1:
                    mcp = stack.enter_context(running(exe, 'mcp', env=env, stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE, text=True))
                    rpc(mcp, 1, 'ping')
                app = stack.enter_context(running(exe, env=env, stdout=log, stderr=log))
                match = wait_for(lambda: re.search(r'SuperJLU ui.ready (\d+\.\d+) ms', logfile.read_text()), 'ui.ready')
                window = xdo('search', '--onlyvisible', '--name', '^SuperJLU$').splitlines()[0]
                xdo('windowfocus', window)
                doc = wait_for(lambda: find(desktop, role=Atspi.Role.DOCUMENT_WEB), 'WebKit 文档')
                profile = sandbox(app.pid)
                def diagnostic():
                    if sys.exc_info()[0] is not None:
                        subprocess.run(['import', '-window', window, str(trial / 'failure.png')], check=False)
                        with (trial / 'accessible.txt').open('w') as trace:
                            for node in nodes(doc):
                                with contextlib.suppress(GLib.Error):
                                    print(node.get_role_name(), node.get_name(), file=trace)
                stack.callback(diagnostic)
                login(doc, base)
                duration = lambda mark: float(wait_for(
                    lambda: re.search(rf'SuperJLU {mark} (\d+\.\d+) ms', logfile.read_text()), mark)[1])
                login_ms = duration('ui-login')
                sync_ms = duration('ui-sync')
                match_tray = wait_for(lambda: re.findall(r'SuperJLU tray.publish (\d+\.\d+) ms', logfile.read_text())[1:],
                                      '同步后的托盘刷新')
                if i == 1:
                    # 等四秒同步提示及其退场动画结束，再拍七页。
                    time.sleep(4.3)
                    pages(doc, window, shots, 'light')
                    pages(doc, window, shots, 'dark')
                    click_named(doc, '课表 Ctrl+', Atspi.Role.PUSH_BUTTON, prefix=True)
                else:
                    pages(doc, window)
                switch_ms = pages(doc, window)
                time.sleep(2)
                row = dict(ready_ms=float(match[1]), login_ms=login_ms, sync_ms=sync_ms,
                           switch_roundtrip_ms=switch_ms, tray_ms=float(match_tray[-1]),
                           steady_tree_pss_kib=steady_pss(app.pid))
                stats = control(base, 'stats')
                assert stats['requests'] > 0 and not stats['unrouted'], stats['unrouted']
                assert set(stats['byHost']) == {'cas.jlu.edu.cn', 'iedu.jlu.edu.cn', 'oa.jlu.edu.cn'}, stats['byHost']
                assert not re.search(r'console-error|CONSOLE (?:JS )?ERROR|Unhandled Promise|页面加载失败',
                                     logfile.read_text(), re.I), logfile.read_text()
                if i == 1:
                    late_tray(doc)
                    concurrent(doc, exe, env)
                    rpc(mcp, 2, 'initialize', {'protocolVersion': '2025-11-25', 'capabilities': {},
                        'clientInfo': {'name': 'acceptance', 'version': '1'}})
                    mcp.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
                    result = rpc(mcp, 3, 'tools/call', {'name': 'compute_gpa', 'arguments': {}})
                    assert result['structuredContent']['gpa'] > 0, result
                    print('先启动 MCP，再打开 GUI 登录；同一 MCP 随后读取成绩', flush=True)
                trials.append(row)
                (trial / 'sim-stats.json').write_text(json.dumps(stats, ensure_ascii=False, indent=2))
                print(json.dumps({'trial': i, **row, **profile, 'sim_requests': stats['requests']},
                                 ensure_ascii=False), flush=True)
        medians = {key: statistics.median(row[key] for row in trials) for key in trials[0]}
        (output / 'measurements.json').write_text(json.dumps({'trials': trials, 'median': medians}, indent=2))
        print('median', json.dumps(medians), flush=True)


if __name__ == '__main__':
    Atspi.init()
    exe, output = (Path(arg).resolve() for arg in sys.argv[1:3])
    run(exe, output, int(sys.argv[3]) if len(sys.argv) > 3 else 5)
