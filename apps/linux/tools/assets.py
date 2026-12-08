#!/usr/bin/env python3
import pathlib
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

source = pathlib.Path(sys.argv[1]).resolve()
output = pathlib.Path(sys.argv[3]).resolve()
root = source.parents[1]
ui = root / 'packages/ui/dist'
core = root / 'packages/core/dist/core.iife.js'
with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
    work = pathlib.Path(tmp)
    shutil.copytree(ui if (ui / 'index.html').is_file() else source / 'placeholder', work / 'ui')
    if sys.argv[4] == 'test':
        shutil.copytree(source / 'testpage', work / 'testpage')
    shutil.copytree(source / 'data/ui', work / 'desktop')
    shutil.copyfile(core if core.is_file() else source / 'placeholder/core.iife.js', work / 'core.iife.js')
    shutil.copyfile(source / 'src/headless.js', work / 'headless.js')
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
