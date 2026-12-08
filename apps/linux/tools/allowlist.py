#!/usr/bin/env python3
"""Generate DNS rules from the core's exported HOST_ALLOWLIST array when present."""
import json
import pathlib
import re
import sys

source, output = map(pathlib.Path, sys.argv[1:])
if source.is_file():
    text = re.sub(r'/\*.*?\*/|//[^\n]*', '', source.read_text(), flags=re.S)
    match = re.search(r'\bHOST_ALLOWLIST\b[^=]*=\s*\[([^\]]*)\]', text)
    if not match:
        raise SystemExit('Update the Linux allowlist generator to match the core export')
    rules = [part.strip().strip('"\'') for part in match[1].split(',') if part.strip()]
    if not rules or any(not re.fullmatch(r'(?:\*\.)?[a-z0-9.-]+', rule) for rule in rules):
        raise SystemExit('Unexpected entries in HOST_ALLOWLIST')
else:
    rules = ['*.jlu.edu.cn', 'jdyy.cn', '*.jdyy.cn', 'api.github.com', 'github.com', 'objects.githubusercontent.com']
rules = [rule for rule in rules if rule not in ('127.0.0.1', 'localhost')]
header = 'static const char *const allowed_hosts[] = {\n' + ''.join(f'    {json.dumps(rule)},\n' for rule in rules) + '};\n'
if not output.exists() or output.read_text() != header:
    output.write_text(header)
