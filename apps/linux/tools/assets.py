#!/usr/bin/env python3
import pathlib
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
ui = root / 'packages/ui/dist'
core = root / 'packages/core/dist/core.iife.js'
ui_builder = root / 'scripts/build-linux/ui.mjs'
for command in (['ci'], ['run', 'build', '-w', '@superjlu/core']):
    subprocess.run([sys.argv[3], *command], cwd=root, check=True)
subprocess.run(['node', ui_builder, mode], cwd=root, check=True)

with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
    work = pathlib.Path(tmp)
    shutil.copytree(ui, work / 'ui')
    if mode == 'debug':
        shutil.copytree(source / 'testpage', work / 'testpage')
        shutil.copyfile(source / 'tests/online.js', work / 'online.js')
    shutil.copytree(source / 'data/ui', work / 'desktop')
    shutil.copyfile(output.parent / 'io.github.sweetcornna.SuperJLU.svg', work / 'desktop/io.github.sweetcornna.SuperJLU.svg')
    design = root / 'packages/design/generated'
    strings = json.loads((design / 'widget-strings.json').read_text())
    (work / 'desktop/widget.ini').write_text('[Widget]\n' + ''.join(f'{key}={value}\n' for key, value in strings.items()))
    shutil.copyfile(core, work / 'core.iife.js')
    headless = (source / 'src/headless.js').read_text().replace('/*SIMULATOR_OPTIONS*/{}',
        '{ simulatorBase: globalThis.__sjSimulatorBase }' if mode == 'debug' else '{}')
    (work / 'headless.js').write_text(headless)
    shutil.copyfile(source / 'src/transport.js', work / 'transport.js')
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

inputs = [root / 'package-lock.json', root / 'package.json', ui_builder,
          output.parent / 'io.github.sweetcornna.SuperJLU.svg']
inputs += [source / 'src/headless.js', source / 'src/transport.js']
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
