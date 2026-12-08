#!/usr/bin/env python3
"""R4-4: real CLI/MCP against isolated XDG data and the test session's Secret Service."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic


def check_mcp_readonly(exe):
    config = Path(os.environ['XDG_CONFIG_HOME'])
    assert (config.parent / 'private-test-session').is_file()
    tool = 'oa_new_matches'
    messages = [
        {'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-11-25',
            'clientInfo': {'name': 'linux-cli-test', 'version': '1'}, 'capabilities': {}}},
        {'method': 'notifications/initialized'},
        {'id': 2, 'method': 'tools/list'},
        {'id': 3, 'method': 'tools/call', 'params': {'name': tool, 'arguments': {}}},
    ]
    data = ''.join(json.dumps({'jsonrpc': '2.0', **message}) + '\n' for message in messages)

    with TemporaryDirectory(prefix='mcp-readonly-', dir=config) as profile:
        env = {key: value for key, value in os.environ.items()
               if key not in {'JLU_SCHEDULE_CSV', 'JLU_GRADES_CSV', 'JLU_EXAMS_CSV'}}
        env['XDG_CONFIG_HOME'] = profile
        root = Path(profile)

        def files():
            return {path.relative_to(root): (path.read_bytes(), path.stat().st_mtime_ns)
                    for path in root.rglob('*') if path.is_file()}

        def run(*args, stdin=''):
            return subprocess.run([exe, *args], env=env, input=stdin, capture_output=True, text=True, timeout=15)

        def check(label, rules):
            before = files()
            start = monotonic()
            result = run('mcp', stdin=data)
            elapsed = (monotonic() - start) * 1000
            assert result.returncode == 0 and not result.stderr, result
            replies = {reply['id']: reply['result'] for reply in map(json.loads, result.stdout.splitlines())}
            assert set(replies) == {1, 2, 3} and replies[1]['protocolVersion'] == '2025-11-25', replies
            assert 'courses_today' in {item['name'] for item in replies[2]['tools']}, replies[2]
            assert {rule['keyword'] for rule in replies[3]['structuredContent']['rules']} == rules, replies[3]
            after = files()
            changed = {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}
            assert not changed, (f'{elapsed:.1f} ms', changed)
            print(f'R4-4 MCP {label}: 3 replies, identical file bytes/mtime, {elapsed:.1f} ms', flush=True)

        check('empty profile', set())
        seed = run('oa', 'subscribe', 'add', '-k', 'R4-4 fixture', '--json')
        assert seed.returncode == 0 and (root / 'superjlu-atlas/store/core_state.enc').is_file(), seed
        check('saved profile', {'R4-4 fixture'})


if __name__ == '__main__':
    check_mcp_readonly(Path(sys.argv[1]).resolve())
