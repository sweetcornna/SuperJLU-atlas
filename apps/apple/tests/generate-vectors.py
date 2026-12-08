#!/usr/bin/env python3
"""Generate public known-answer fixtures or verify CryptoKit output with Python."""
import base64
import json
import sys
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def b64(value):
    return base64.b64encode(value).decode("ascii")


def generate():
    path = Path(__file__).parent / "vectors" / "jlut1.json"
    vectors = []
    for i, (name, plain) in enumerate([
        ("session", '{"课程":"微积分","loggedIn":false}'.encode()),
        ("empty", b""),
        ("official_gpa", bytes(range(256))),
    ]):
        key = bytes((i + n) % 256 for n in range(32))
        nonce = bytes(i * 12 + n for n in range(12))
        aad = f"jlu-toolkit:{name}".encode()
        sealed = b"JLUT1" + nonce + AESGCM(key).encrypt(nonce, plain, aad)
        vectors.append(dict(name=name, key=b64(key), nonce=b64(nonce), plain=b64(plain), record=b64(sealed)))
    path.write_text(json.dumps(vectors, indent=2) + "\n")


def verify(path):
    vectors = json.loads(path.read_text())
    for vector in vectors:
        key = base64.b64decode(vector["key"])
        record = base64.b64decode(vector["record"])
        assert record.startswith(b"JLUT1")
        aad = f'jlu-toolkit:{vector["name"]}'.encode()
        assert AESGCM(key).decrypt(record[5:17], record[17:], aad) == base64.b64decode(vector["plain"])
    print(f"Python AESGCM decrypted {len(vectors)} CryptoKit records")


if __name__ == "__main__":
    verify(Path(sys.argv[1])) if len(sys.argv) > 1 else generate()
