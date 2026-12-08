#!/usr/bin/env python3
"""Exercise the official IIFE and UI against a private school simulator."""
import contextlib
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def until(check, label, seconds=30):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(0.05)
    raise RuntimeError(f'Timed out waiting for {label}')


def control(base, route, data=None):
    request = Request(base + '/__sim/' + route, data, {'Content-Type': 'application/json'})
    with urlopen(request, timeout=2) as response:
        return json.load(response)


@contextlib.contextmanager
def running(*args, **kwargs):
    with subprocess.Popen(args, **kwargs) as proc:
        try:
            yield proc
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=10)


def cli(exe, base, env, output):
    env = {k: v for k, v in env.items() if k not in ('DISPLAY', 'WAYLAND_DISPLAY')}
    empty = subprocess.run([exe, 'login', '--user', 'simstu'], input='', capture_output=True, text=True, env=env, timeout=10)
    assert empty.returncode == 130 and '交互输入已结束' in empty.stderr, empty

    csv = output / '成绩.csv'
    csv.write_text('课程,学分,成绩,学期\n样例课程,2,95,2026-2027-1\n')
    cmd = [exe, 'gpa', str(csv), '--json']
    result = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=10)
    assert result.returncode == 0 and json.loads(result.stdout)['credits'] == 2, result
    result = subprocess.check_output([exe, 'gpa', '-', '--json'], input=csv.read_text(), env=env, text=True)
    assert json.loads(result)['credits'] == 2, result
    schedule = output / '课表.csv'
    schedule.write_text('课程,教师,地点,星期,开始节,结束节,周次\n样例课程,教师,教室,1,1,2,1\n')
    ics = output / '课表.ics'
    subprocess.run([exe, 'ics', schedule, '--first-monday', '2026-09-07', '--out', ics], env=env, check=True)
    assert 'SUMMARY:样例课程' in ics.read_text()
    print('R3-21 · CLI reads a CSV path and stdin, and writes UTF-8 ICS', flush=True)

    def wechat():
        try:
            return control(base, 'wechat-code?username=simstu')['code']
        except HTTPError as error:
            if error.code != 404:
                raise
            return None

    start = time.monotonic()
    with running(exe, 'login', '--user', 'simstu', '--json', stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                 stderr=subprocess.PIPE, env=env, text=True) as login:
        login.stdin.write('Sim-Passw0rd!\n')
        login.stdin.flush()
        code = until(wechat, 'CLI second factor', 15)
        out, err = login.communicate(code + '\n', timeout=15)
        assert login.returncode == 0, (out, err)
        assert json.loads(out)['username'] == 'simstu', out
    login_ms = round((time.monotonic() - start) * 1000, 1)
    start = time.monotonic()
    sync = subprocess.run([exe, 'sync', '--force', '--json'], env=env, capture_output=True, text=True, timeout=25)
    sync_ms = round((time.monotonic() - start) * 1000, 1)
    (output / 'sync.json').write_text(sync.stdout)
    assert sync.returncode == 0, (sync.stdout, sync.stderr)
    result = subprocess.check_output([exe, 'gpa', '--json'], env=env, text=True, timeout=10)
    gpa = json.loads(result)
    assert gpa['gpa'] > 0 and gpa['courses'] > 0, gpa
    print(f'CLI login_ms={login_ms} sync_ms={sync_ms} gpa={gpa["gpa"]} courses={gpa["courses"]}; terminal EOF=130', flush=True)

    control(base, 'config', b'{"rttMs": 1200}')
    calls = [
        {'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-11-25',
            'clientInfo': {'name': 'test', 'version': '1'}, 'capabilities': {}}},
        {'method': 'notifications/initialized'},
        {'id': 2, 'method': 'tools/call', 'params': {'name': 'list_campuses', 'arguments': {}}},
        {'method': 'notifications/cancelled', 'params': {'requestId': 2}},
        {'id': 3, 'method': 'ping'},
        {'id': 4, 'method': 'tools/call', 'params': {'name': 'compute_gpa', 'arguments': {}}},
    ]
    data = '\n'.join(json.dumps({'jsonrpc': '2.0', **call}) for call in calls)
    mcp = subprocess.run([exe, 'mcp'], env=env, input=data, capture_output=True, text=True, timeout=25)
    assert mcp.returncode == 0 and not mcp.stderr, mcp
    responses = {row['id']: row for row in map(json.loads, mcp.stdout.splitlines())}
    assert set(responses) == {1, 3, 4} and all('result' in row for row in responses.values()), responses
    assert responses[4]['result']['structuredContent']['gpa'] == gpa['gpa'], responses[4]
    print('MCP cancellation sent during a network tool; ping and cached GPA completed before stdin EOF exit', flush=True)
    mcp = subprocess.run([exe, 'mcp'], env={**env, 'JLU_GRADES_CSV': str(csv)}, input=data, capture_output=True,
                         text=True, timeout=25, check=True)
    response, = (row for row in map(json.loads, mcp.stdout.splitlines()) if row['id'] == 4)
    assert response['result']['structuredContent']['credits'] == 2, response
    print('R3-21 · MCP reads an environment-selected CSV', flush=True)
    control(base, 'config', b'{"rttMs": 30}')


def desktop(exe, env, output):
    log = output / 'online.log'
    env = {**env, 'XDG_CONFIG_HOME': str(Path(env['XDG_CONFIG_HOME']) / 'desktop')}
    with log.open('w') as stream, (output / 'desktop-mock.log').open('w') as mock_log, \
         running(sys.executable, str(Path(__file__).with_name('mock.py')), str(output), stdout=mock_log, stderr=mock_log):
        until((output / 'mock-ready').is_file, 'desktop D-Bus services')
        with running(exe, '--test-online', env=env, stdout=stream, stderr=stream) as proc:
            def report():
                logs = log.read_text()
                if 'SUPERJLU_ONLINE_FAILED' in logs or proc.poll() is not None:
                    raise RuntimeError(logs)
                return next((line.split('SUPERJLU_ONLINE ', 1)[1] for line in logs.splitlines()
                             if 'SUPERJLU_ONLINE ' in line), None)

            try:
                result = json.loads(until(report, 'WebKit login and course render'))
            finally:
                subprocess.run(['import', '-window', 'root', str(output / 'online.png')], check=True)
            assert result['next'] and result['slots'] > 0 and result['grades'] > 0 and result['reminders'] > 0, result
            owner, item = (output / 'tray.txt').read_text().split()
            tooltip = subprocess.check_output(['gdbus', 'call', '--session', '--dest', owner, '--object-path', item,
                '--method', 'org.freedesktop.DBus.Properties.Get', 'org.kde.StatusNotifierItem', 'ToolTip'], text=True)
            assert result['next'] in tooltip, (result, tooltip[-300:])
            print('WebKit ' + json.dumps(result, ensure_ascii=False), flush=True)

        with (output / 'background.log').open('w') as background, \
             running(exe, '--background', env=env, stdout=background, stderr=background):
            def background_tooltip():
                current_owner, current_item = (output / 'tray.txt').read_text().split()
                if current_owner == owner:
                    return None
                value = subprocess.check_output(['gdbus', 'call', '--session', '--dest', current_owner,
                    '--object-path', current_item, '--method', 'org.freedesktop.DBus.Properties.Get',
                    'org.kde.StatusNotifierItem', 'ToolTip'], text=True)
                return result['next'] in value

            until(background_tooltip, 'background restart restores the cached timetable')
            visible = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', '^SuperJLU$'],
                                     capture_output=True, check=False)
            assert not visible.stdout
            print('L3 · background restart restored the cached timetable without showing a window', flush=True)


if __name__ == '__main__':
    exe, output = (Path(arg).resolve() for arg in sys.argv[1:])
    sim_src = Path(__file__).resolve().parents[3] / 'packages/sim/src/cli.ts'
    with (output / 'sim.log').open('w') as sim_log, running('node', sim_src, '--no-https',
            stdout=subprocess.PIPE, stderr=sim_log, text=True) as sim:
        assert select.select([sim.stdout], [], [], 10)[0], 'simulator did not start'
        info = json.loads(sim.stdout.readline())
        base = info['baseUrl']
        env = {**os.environ, 'SUPERJLU_SIMULATOR_BASE': base}
        cli(exe, base, env, output)
        control(base, 'reset?state=1', b'')
        desktop(exe, env, output)
        stats = control(base, 'stats')
        assert set(stats['byHost']) == {'cas.jlu.edu.cn', 'iedu.jlu.edu.cn', 'oa.jlu.edu.cn'}, stats['byHost']
        (output / 'sim-stats.json').write_text(json.dumps(stats, ensure_ascii=False, indent=2))
        print(f'Simulator only: desktop_requests={stats["requests"]}', flush=True)
