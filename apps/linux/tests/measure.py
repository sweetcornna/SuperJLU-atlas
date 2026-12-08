#!/usr/bin/env python3
"""Measure process start to ui.ready, then read steady-state Linux process memory."""
from pathlib import Path
import re
import select
import statistics
import subprocess
import sys
import time


def memory_tree(pid):
    tree = {}
    stack = [pid]
    while stack:
        current = stack.pop()
        if current in tree:
            continue
        process = Path('/proc') / str(current)
        try:
            rollup = (process / 'smaps_rollup').read_text()
            values = {key: int(kib) for key, kib in re.findall(r'^([\w_]+):\s*(\d+) kB', rollup, re.M)}
            private = values['Private_Clean'] + values['Private_Dirty'] + values.get('Private_Hugetlb', 0)
            tree[current] = (values['Rss'], private)
            children = {int(child) for file in process.glob('task/*/children') for child in file.read_text().split()}
            stack.extend(children)
        except (ProcessLookupError, FileNotFoundError):
            continue
    return tree


trials = []
for trial in range(int(sys.argv[2])):
    with subprocess.Popen([sys.argv[1]], stdout=subprocess.PIPE, bufsize=0) as app:
        try:
            deadline = time.monotonic() + 15
            match = None
            while select.select([app.stdout], [], [], max(0, deadline - time.monotonic()))[0]:
                line = app.stdout.readline()
                if not line:
                    break
                match = re.fullmatch(rb'SuperJLU ui.ready (\d+\.\d+) ms\n', line)
                if match:
                    break
            if not match:
                raise RuntimeError('ui.ready did not arrive')
            time.sleep(2)
            tree = memory_tree(app.pid)
            main_rss, main_private = tree[app.pid]
            data = {'ready_ms': float(match[1]), 'main_rss_kib': main_rss, 'main_private_kib': main_private,
                    'tree_rss_kib': sum(row[0] for row in tree.values()),
                    'tree_private_kib': sum(row[1] for row in tree.values()), 'processes': len(tree)}
            trials.append(data)
            print(f'run={trial + 1}', *(f'{key}={value}' for key, value in data.items()), flush=True)
        finally:
            app.terminate()
print(*(f'median_{key}={statistics.median(run[key] for run in trials)}' for key in trials[0]))
