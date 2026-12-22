"""Combine the generated SuperJLU mark and colors for the desktop icon."""
import json
from pathlib import Path
import sys
from xml.etree import ElementTree as ET

mark, colors, output = map(Path, sys.argv[1:])
path = ET.parse(mark).getroot().find('{http://www.w3.org/2000/svg}path').get('d')
color = json.loads(colors.read_text())['light']
output.write_text(f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14.4" fill="{color['accentFill']}"/>
  <path transform="translate(6.4 6.4) scale(0.05)" fill="{color['onAccent']}" d="{path}"/>
</svg>
''')
