"""Keep the frozen backend tests independent of the GitHub VM's boot time."""

import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

suite = unittest.defaultTestLoader.discover("server")
clock = SimpleNamespace(time=time.time, monotonic=lambda: time.monotonic() + 60)
with patch("app.time", clock):
    result = unittest.TextTestRunner().run(suite)
raise SystemExit(not result.wasSuccessful())
