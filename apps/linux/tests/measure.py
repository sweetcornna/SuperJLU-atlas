#!/usr/bin/env python3
"""Measure startup and /proc RSS at the ui.ready marker on a software-rendered display."""
from pathlib import Path
import re
import select
import statistics
import subprocess
import sys
import time


def rss(pid):
    total = 0
    processes = 0
    stack = [pid]
    while stack:
        process = Path('/proc') / str(stack.pop())
        try:
            status = (process / 'status').read_text()
            size = re.search(r'^VmRSS:\s*(\d+) kB', status, re.M)
            if size:
                total += int(size[1])
                processes += 1
            children = {int(pid) for file in process.glob('task/*/children') for pid in file.read_text().split()}
            stack.extend(children)
        except ProcessLookupError:
            continue
        except FileNotFoundError:
            continue
    return total, processes

ready_values = []
rss_values = []
for trial in range(int(sys.argv[2])):
    with subprocess.Popen([sys.argv[1]], stdout=subprocess.PIPE, text=True) as app:
        try:
            if not select.select([app.stdout], [], [], 15)[0]:
                raise RuntimeError('ui.ready did not arrive')
            line = app.stdout.readline()
            match = re.fullmatch(r'SuperJLU ui.ready (\d+\.\d+) ms\n', line)
            if not match:
                raise RuntimeError(f'Missing ui.ready: {line!r}')
            total, count = rss(app.pid)
            main = int(re.search(r'^VmRSS:\s*(\d+) kB', Path(f'/proc/{app.pid}/status').read_text(), re.M)[1])
            ready_values.append(float(match[1]))
            rss_values.append(total)
            print(f'run={trial + 1} ready_ms={match[1]} main_rss_kib={main} tree_rss_kib={total} processes={count}')
        finally:
            app.terminate()
print(f'median_ready_ms={statistics.median(ready_values):.3f} median_tree_rss_kib={statistics.median(rss_values):.0f}')
