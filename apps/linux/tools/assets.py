#!/usr/bin/env python3
import pathlib
import fcntl
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

source = pathlib.Path(sys.argv[1]).resolve()
output = pathlib.Path(sys.argv[4]).resolve()
depfile = pathlib.Path(sys.argv[5])
mode = sys.argv[6]
root = source.parents[1]
ui_builder = root / 'scripts/build-linux/ui.mjs'
lockfile = root / 'package-lock.json'
install_stamp = root / 'node_modules/.superjlu-linux-lock'
lock = root / 'build/.superjlu-linux-npm.lock'
lock.parent.mkdir(exist_ok=True)
with lock.open('a') as install_lock:
    fcntl.flock(install_lock, fcntl.LOCK_EX)
    digest = hashlib.sha256(lockfile.read_bytes()).hexdigest()
    if not install_stamp.exists() or install_stamp.read_text() != digest:
        subprocess.run([sys.argv[3], 'ci'], cwd=root, check=True)
        install_stamp.write_text(digest)

with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
    work = pathlib.Path(tmp)
    subprocess.run(['node', ui_builder, mode, work], cwd=root, check=True)
    if mode == 'debug':
        shutil.copytree(source / 'testpage', work / 'testpage')
        shutil.copyfile(source / 'tests/online.js', work / 'online.js')
    (work / 'desktop').mkdir()
    shutil.copyfile(source / 'data/ui/desktop.ini', work / 'desktop/desktop.ini')
    icon = output.parent / 'io.github.sweetcornna.SuperJLU.png'
    shutil.copyfile(icon, work / 'desktop' / icon.name)
    design = root / 'packages/design/generated'
    strings = json.loads((design / 'widget-strings.json').read_text())
    (work / 'desktop/widget.ini').write_text('[Widget]\n' + ''.join(f'{key}={value}\n' for key, value in strings.items()))
    headless = (source / 'src/headless.js').read_text().replace('/*SIMULATOR_OPTIONS*/{}',
        '{ simulatorBase: globalThis.__sjSimulatorBase }' if mode == 'debug' else '{}')
    (work / 'headless.js').write_text(headless)
    for script in ('transport.js', 'timers.js', 'bridge.js'):
        shutil.copyfile(source / 'src' / script, work / script)
    resource = ET.Element('gresources')
    group = ET.SubElement(resource, 'gresource', prefix='/superjlu')
    paths = sorted(p.relative_to(work).as_posix() for p in work.rglob('*') if p.is_file())
    for path in paths:
        ET.SubElement(group, 'file', compressed='true').text = path
    ET.ElementTree(resource).write(work / 'assets.xml')
    subprocess.run([sys.argv[2], 'assets.xml', '--generate-source', '--c-name=superjlu_assets',
                    '--target=assets.c'], cwd=work, check=True)
    generated = (work / 'assets.c').read_bytes()
    if not output.exists() or output.read_bytes() != generated:
        output.write_bytes(generated)

inputs = [lockfile, root / 'package.json', ui_builder, root / 'scripts/build-common/guard.mjs',
          root / 'scripts/build-common/version.mjs', icon]
inputs += [source / 'src' / script for script in ('headless.js', 'transport.js', 'timers.js', 'bridge.js')]
for path in [source / 'data/ui', root / 'packages/core/src', root / 'packages/core/scripts',
             root / 'packages/ui/src', root / 'packages/ui/scripts', root / 'packages/design',
             *([source / 'testpage'] if mode == 'debug' else [])]:
    inputs.extend([path, *path.rglob('*')])
inputs += list((root / 'packages').glob('*/package.json'))
if mode == 'debug':
    inputs.append(source / 'tests/online.js')
def escape(path):
    return str(path).replace(' ', r'\ ').replace('#', r'\#').replace('$', '$$')
depfile.write_text(f'{escape(output.name)}: ' + ' '.join(map(escape, inputs)) + '\n')
