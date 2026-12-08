"""Fixtures with a public test key. Never use this key for application data."""
import json
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

root = Path(__file__).parent
key = bytes(range(32))
samples = [("session", '{"用户":"同学","ok":true}'.encode()), ("empty", b"")]
vectors = []
for index, (name, plain) in enumerate(samples):
    nonce = bytes(range(index * 12, (index + 1) * 12))
    encrypted = b"JLUT1" + nonce + AESGCM(key).encrypt(
        nonce, plain, f"jlu-toolkit:{name}".encode()
    )
    vectors.append({
        "name": name, "key": key.hex(), "nonce": nonce.hex(),
        "plain": plain.hex(), "jlu": encrypted.hex()
    })
(root / "jlut1.json").write_text(json.dumps(vectors, indent=2) + "\n", encoding="utf-8")
