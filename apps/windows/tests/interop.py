"""Exercise real Windows Credential Manager and an HTTP server on synthetic data."""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import sys
from threading import Event, Thread
import uuid

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from keyring.backends.Windows import WinVaultKeyring

native, out = map(Path, sys.argv[1:])
vectors = json.loads((Path(__file__).parent / "vectors/jlut1.json").read_text())
for v in vectors:
    encrypted = (out / f'{v["name"]}.enc').read_bytes()
    assert encrypted[:5] == b"JLUT1"
    assert AESGCM(bytes.fromhex(v["key"])).decrypt(
        encrypted[5:17], encrypted[17:], f'jlu-toolkit:{v["name"]}'.encode()
    ) == bytes.fromhex(v["plain"])
print("C++ to Python JLUT1 decryption passed", flush=True)

key = bytes(range(32))
encoded = base64.b64encode(key).decode()
service = "SuperJLU.Atlas.Interop." + uuid.uuid4().hex
backend = WinVaultKeyring()
backend.persist = "session"
try:
    backend.set_password(service, "storage-key", encoded)
    subprocess.run([native, "credential", service, encoded], check=True)
    assert backend.get_password(service, "storage-key") == base64.b64encode(key[::-1]).decode()
    backend.set_password(service, "storage-key", encoded)
    backend.set_password(service, "different-user", "preserve me")
    subprocess.run([native, "credential", service, encoded], check=True)
    assert backend.get_password(service, "storage-key") == base64.b64encode(key[::-1]).decode()
    assert backend.get_password(service, "different-user") == "preserve me"
    print("Python keyring and Windows Credential Manager primary and compound names passed", flush=True)
finally:
    for user in ("storage-key", "different-user"):
        if backend.get_password(service, user) is not None:
            backend.delete_password(service, user)


class Fake(BaseHTTPRequestHandler):
    target_hits = 0

    def do_GET(self):
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Set-Cookie", "a=1; Path=/")
            self.send_header("Location", "/target")
            self.send_header("Set-Cookie", "b=2; Path=/")
            self.end_headers()
        elif self.path == "/slow":
            self.send_response(200)
            self.end_headers()
            for _ in range(15):
                try:
                    self.wfile.write(b"x")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    break
                Event().wait(.04)
        else:
            if self.path == "/target":
                type(self).target_hits += 1
            self.send_response(200)
            self.send_header("Cache-Control", "public, max-age=3600")
            self.end_headers()
            self.wfile.write(self.headers.get("Cookie", "none").encode())


with ThreadingHTTPServer(("127.0.0.1", 0), Fake) as server:
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        subprocess.run([native, "http", f"http://127.0.0.1:{server.server_port}"], check=True)
        assert Fake.target_hits == 0
    finally:
        server.shutdown()
