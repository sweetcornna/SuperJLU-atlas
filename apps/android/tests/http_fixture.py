"""Run on the development host, then adb reverse tcp:18766 tcp:18766."""
from gzip import compress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from socket import timeout
from time import monotonic, sleep


closures = {}


class Fixture(BaseHTTPRequestHandler):
    def respond(self, body=b"", encoding=None):
        self.send_response(200)
        if encoding:
            self.send_header("Content-Encoding", encoding)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("X-Order", "1")
            self.send_header("Set-Cookie", "a=1; Path=/")
            self.send_header("X-Order", "2")
            self.send_header("Set-Cookie", "b=2; Path=/")
            self.send_header("Location", "/redirect-followed")
            self.end_headers()
        elif self.path == "/slow":
            self.send_response(200)
            self.send_header("Content-Length", "8")
            self.end_headers()
            for byte in b"delayed!":
                try:
                    self.wfile.write(bytes([byte]))
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    break
                sleep(0.15)
        elif self.path.startswith("/stall/"):
            key = self.path.removeprefix("/stall/")
            closures[key] = "waiting"
            started = monotonic()
            sleep(0.24)
            self.send_response(200)
            self.send_header("Content-Length", "8")
            self.end_headers()
            try:
                self.wfile.write(b"a")
                self.wfile.flush()
                closures[key] = "body"
                self.connection.settimeout(3)
                self.connection.recv(1)
                closures[key] = str(round((monotonic() - started) * 1000))
            except (BrokenPipeError, ConnectionResetError):
                closures[key] = str(round((monotonic() - started) * 1000))
            except timeout:
                closures[key] = "open"
        elif self.path.startswith("/closure/"):
            self.respond(closures.get(self.path.removeprefix("/closure/"), "missing").encode())
        elif self.path == "/cookie":
            self.respond(self.headers.get("Cookie", "").encode())
        elif self.path == "/limit":
            self.respond(b"a" * 4096)
        elif self.path == "/gzip-limit":
            self.respond(compress(b"a" * 4096), "gzip")
        elif self.path == "/default-limit":
            self.respond(compress(b"a" * (24 * 1024 * 1024 + 1)), "gzip")
        elif self.path == "/external":
            self.respond(b"SuperJLU local external-link test")
        else:
            self.respond()

    def do_POST(self):
        self.respond(self.rfile.read(int(self.headers["Content-Length"])))

    def do_HEAD(self):
        self.respond(b"head")


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 18766), Fixture).serve_forever()
