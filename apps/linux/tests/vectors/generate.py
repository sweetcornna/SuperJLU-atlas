#!/usr/bin/env python3
"""Generate fixtures with public, deterministic test bytes only."""
from base64 import b64encode
import json
from pathlib import Path
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

# Public test input; unrelated to any stored master key.
material = bytes(range(32))

def encode(value):
    return b64encode(value).decode()

vectors = []
for i, (name, data) in enumerate([
    ('empty', b''), ('session-jwxt', '{"测试":[1,true,null]}'.encode()),
    ('binary', bytes(range(256))),
]):
    nonce = i.to_bytes(12, 'big')
    blob = b'JLUT1' + nonce + AESGCM(material).encrypt(nonce, data, f'jlu-toolkit:{name}'.encode())
    vectors.append({'name': name, 'clear': encode(data), 'sealed': encode(blob)})
Path(__file__).with_name('jlut1.json').write_text(json.dumps(vectors, indent=2) + '\n')
