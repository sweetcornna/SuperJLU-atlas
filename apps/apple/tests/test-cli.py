#!/usr/bin/env python3
"""Exercise the bundled executable with a synthetic Core API and loopback HTTP."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


app, scratch = map(Path, sys.argv[1:])
fixture = Path(__file__).with_name("core-fixture.js")
with tempfile.TemporaryDirectory(prefix="cli-test-", dir=scratch) as tmp:
    tmp = Path(tmp)
    bundle = tmp / "SuperJLU.app"
    shutil.copytree(app, bundle)
    fixture_destination = bundle / "Contents" / "Resources" / "core.iife.js"
    shutil.copyfile(fixture, fixture_destination)
    command = tmp / "superjlu"
    command.symlink_to(bundle / "Contents" / "Helpers" / "superjlu")

    def run(*args, stdin=""):
        return subprocess.run([command, *args], input=stdin, text=True, capture_output=True, timeout=15,
                              env={**os.environ, "SUPERJLU_SCHOOL_SIMULATOR": "http://127.0.0.1:18091"})

    today = run("today")
    assert (today.returncode, today.stdout, today.stderr) == (0, "clean\n", ""), today
    prompt = run("prompt", stdin="1999\n")
    assert (prompt.returncode, prompt.stdout, prompt.stderr) == (0, "1999\n", "fixture? "), prompt
    error = run("error")
    assert (error.returncode, error.stdout, error.stderr) == (7, "", "test error\n"), error

    rpc = run("mcp", stdin=(
        '{"jsonrpc":"2.0","id":3,"method":"delayed"}\n'
        '{"jsonrpc":"2.0","method":"notifications/initialized"}\n'
        '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n'
        '{"jsonrpc":"2.0","id":2,"method":"unsupported"}\n'
        "invalid json\n"
    ))
    replies = [json.loads(line) for line in rpc.stdout.splitlines()]
    assert rpc.returncode == 0 and not rpc.stderr, rpc
    assert [row["id"] for row in replies[:-1]].count(3) == 0 and replies[-1]["id"] == 3, replies
    assert {row["id"]: row.get("result", row.get("error")) for row in replies} == {
        1: {"method": "initialize"}, 2: "unsupported", 3: {"method": "delayed"},
        None: {"code": -32700, "message": "Parse error"},
    }, replies
    print("CLI fixture passed: symlink, HTTP, URL, GBK, base64, prompt, exit code, 4 MCP replies")
