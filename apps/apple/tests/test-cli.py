#!/usr/bin/env python3
"""Exercise the bundled core over MCP and isolate CLI bridge behavior with a fixture."""
import base64
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
from runpy import run_path
import subprocess
import sys
import tempfile
from threading import Thread
from time import monotonic
from uuid import uuid4


app, scratch = map(Path, sys.argv[1:3])
keychain_path, archive_id = sys.argv[3:]
fixture = Path(__file__).with_name("core-fixture.js")
app_id = "io.github.sweetcornna.superjlu"


@contextmanager
def isolated_school():
    handler = run_path(Path(__file__).with_name("http-fixture.py"))["Fixture"]
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield server.server_port, f"school-simulator-{server.server_port}"
        finally:
            server.shutdown()
            worker.join()


with tempfile.TemporaryDirectory(prefix="cli-test-", dir=scratch) as tmp, isolated_school() as (port_number, profile):
    tmp = Path(tmp)
    bundle = tmp / "SuperJLU.app"
    shutil.copytree(app, bundle)
    fixture_destination = bundle / "Contents" / "Resources" / "core.iife.js"
    command = tmp / "superjlu"
    command.symlink_to(bundle / "Contents" / "Helpers" / "superjlu")

    imported = tmp / "输入.csv"
    exported = tmp / "输出.ics"
    content = "课程,教室\n微积分,甲楼\n"
    imported.write_text(content, encoding="utf-8")

    env = {**os.environ, "SUPERJLU_SCHOOL_SIMULATOR": f"http://127.0.0.1:{port_number}",
           "SUPERJLU_TEST_NO_KEYCHAIN_UI": "1"}

    def run(*args, stdin="", launcher=command):
        return subprocess.run([launcher, *args], input=stdin, text=True, capture_output=True,
                              timeout=15, cwd=home, env=env)

    # Use real storage and fail on any attempted host write before it can alter the fixture.
    home = tmp / "home"
    home.mkdir()
    env["CFFIXED_USER_HOME"] = str(home)
    helpers = bundle / "Contents" / "Helpers"
    env["PATH"] = str(helpers) + os.pathsep + env["PATH"]
    root = home / "Library/Application Support" / app_id / profile
    for name in ("JLU_SCHEDULE_CSV", "JLU_GRADES_CSV", "JLU_EXAMS_CSV"):
        env.pop(name, None)
    with fixture_destination.open("a", encoding="utf-8") as script:
        script.write("""
        ;(() => {
          const create = SuperJLUCore.createSuperJLU;
          SuperJLUCore = {createSuperJLU(host, options) {
            for (const [group, method] of [['store', 'set'], ['store', 'delete'], ['store', 'compareAndSet'], ['store', 'clearAll'],
              ['prefs', 'set'], ['widget', 'publish'], ['notify', 'schedule'], ['notify', 'show']]) {
              host[group][method] = () => {
                const operation = group + '.' + method;
                console.error(operation);
                throw new Error('Unexpected MCP write: ' + operation);
              };
            }
            return create(host, options);
          }};
        })();
        """)

    def files():
        return {path.relative_to(root): (path.read_bytes(), path.stat().st_mtime_ns)
                for path in root.rglob("*") if path.is_file()}

    def readonly_mcp(label, launcher=command):
        tool = "oa_new_matches"
        messages = [
            {"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25",
                "clientInfo": {"name": "apple-cli-test", "version": "1"}, "capabilities": {}}},
            {"method": "notifications/initialized"},
            {"id": 2, "method": "tools/list"},
            {"id": 3, "method": "tools/call", "params": {"name": tool, "arguments": {}}},
        ]
        before = files()
        start = monotonic()
        result = run("mcp", launcher=launcher,
                     stdin="".join(json.dumps({"jsonrpc": "2.0", **msg}) + "\n" for msg in messages))
        elapsed = (monotonic() - start) * 1000
        assert result.returncode == 0, result
        replies = {reply["id"]: reply["result"] for reply in map(json.loads, result.stdout.splitlines())}
        assert set(replies) == {1, 2, 3} and replies[1]["protocolVersion"] == "2025-11-25", replies
        assert "courses_today" in {item["name"] for item in replies[2]["tools"]}, replies[2]
        assert replies[3]["structuredContent"]["rules"] == [], replies[3]
        after = files()
        changed = {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}
        assert not result.stderr and not changed, (f"{elapsed:.1f} ms", result.stderr, changed)
        print(f"MCP {label}: 3 replies, zero host writes and identical file bytes/mtime, {elapsed:.1f} ms", flush=True)

    readonly_mcp("A8-2 symlink")
    readonly_mcp("A8-2 absolute path", helpers / "superjlu")
    readonly_mcp("A8-2 bare command on PATH", "superjlu")
    root.mkdir(parents=True)
    shutil.copyfile(imported, root / "fixture.csv")
    readonly_mcp("profile with an existing file")

    (root / "store-keychain").write_text(json.dumps({"path": keychain_path, "id": archive_id}), encoding="utf-8")
    shutil.copyfile(fixture, fixture_destination)
    env["JLU_SCHEDULE_CSV"] = str(imported)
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

    start = monotonic()
    cleared = run("clear")
    clear_ms = (monotonic() - start) * 1000
    assert cleared.returncode == 0, cleared
    saved = run("version", name)
    assert saved.returncode == 0 and json.loads(saved.stdout) == {"value": None, "rev": 1 << 32}, saved
    print(f"R6P-2 CLI clearAll: old record absent at rev {1 << 32}, process and bridge {clear_ms:.1f} ms")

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
