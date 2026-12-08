#!/usr/bin/env python3
"""Loopback fixture for both apps' bridge test page."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Fixture(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/echo")
            self.send_header("Set-Cookie", "first=1; Path=/")
            self.send_header("X-Middle", "preserve")
            self.send_header("Set-Cookie", "second=2; Expires=Wed, 21 Oct 2030 07:28:00 GMT")
            body = b""
        else:
            self.send_response(200)
            body = self.headers.get("Cookie", "clean").encode()
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 18091), Fixture).serve_forever()
