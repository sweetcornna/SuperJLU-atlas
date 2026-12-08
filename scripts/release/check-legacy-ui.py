"""Check the inline JavaScript shipped by the frozen Python UI."""

import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from jlu_toolkit.ui_page import PAGE

with TemporaryDirectory() as directory:
    for index, script in enumerate(re.findall(r"<script>(.*?)</script>", PAGE, re.S)):
        path = Path(directory) / f"page{index}.js"
        path.write_text(script, encoding="utf-8")
        subprocess.run(["node", "--check", str(path)], check=True)
