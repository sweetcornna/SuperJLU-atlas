#!/usr/bin/env python3
"""Exercise the bundled executable with a synthetic Core API and loopback HTTP."""
import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4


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

    imported = tmp / "输入.csv"
    exported = tmp / "输出.ics"
    content = "课程,教室\n微积分,甲楼\n"
    imported.write_text(content, encoding="utf-8")

    env = {**os.environ, "SUPERJLU_SCHOOL_SIMULATOR": "http://127.0.0.1:18091", "JLU_SCHEDULE_CSV": str(imported)}

    def run(*args, stdin=""):
        return subprocess.run([command, *args], input=stdin, text=True, capture_output=True, timeout=15, env=env)

    for source in (str(imported), "-"):
        files = run("files", source, exported, stdin=content)
        assert files.returncode == 0, files
        assert exported.read_text(encoding="utf-8") == content
    mcp_files = run("mcp", stdin='{"jsonrpc":"2.0","id":1,"method":"files"}\n')
    assert json.loads(mcp_files.stdout)["result"] == base64.b64encode(content.encode()).decode(), mcp_files
    print("R3-21 file hooks: UTF-8 export, named CSV, stdin, MCP JLU_SCHEDULE_CSV")

    # Keep MCP open across two CLI invocations sharing the same record.
    name = "cas-" + uuid4().hex
    increments = 200
    with subprocess.Popen([command, "mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, env=env) as mcp:
        mcp.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n')
        mcp.stdin.flush()
        assert json.loads(mcp.stdout.readline())["id"] == 1
        mcp.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "increment",
                                    "params": {"name": name, "count": increments}}) + "\n")
        mcp.stdin.flush()
        other = run("increment", name, str(increments))
        assert other.returncode == 0, other
        conflicts = json.loads(other.stdout) + json.loads(mcp.stdout.readline())["result"]
        saved = run("version", name)
        assert saved.returncode == 0, saved
        assert json.loads(saved.stdout) == {"value": 2 * increments, "rev": 2 * increments}, saved
        mcp.stdin.close()
        assert mcp.wait(timeout=15) == 0, mcp.stderr.read()
    print(f"Cross-process CAS: rev {2 * increments}, value {2 * increments}, {conflicts} conflicts")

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
