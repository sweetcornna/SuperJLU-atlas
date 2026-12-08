"""Generate public, deterministic AES-GCM fixtures. These bytes are test data only."""
import hashlib
import json
import sys
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

name = "session-cas"
master = hashlib.sha256(b"SuperJLU JLUT1 test master").digest()
wrapping = hashlib.sha256(b"SuperJLU JLUK1 test wrapper").digest()
nonce = bytes(range(12))
wrap_nonce = bytes(range(12, 24))
plaintext = '{"课程":"高等数学","count":42}'.encode()

if len(sys.argv) == 2:
    result = Path(sys.argv[1])
    wrapped = (result / "java-jluk1.bin").read_bytes()
    assert wrapped[:6] == b"JLUK1\x0c"
    assert AESGCM(wrapping).decrypt(wrapped[6:18], wrapped[18:], None) == master
    sealed = (result / "java-jlut1.bin").read_bytes()
    assert sealed[:5] == b"JLUT1"
    assert AESGCM(master).decrypt(sealed[5:17], sealed[17:], f"jlu-toolkit:{name}".encode()) == plaintext
    print("Python decrypted Java JLUT1 and JLUK1")
else:
    data = {
        "name": name,
        "master": master.hex(),
        "wrapping": wrapping.hex(),
        "nonce": nonce.hex(),
        "wrap_nonce": wrap_nonce.hex(),
        "plaintext": plaintext.hex(),
        "jlut1": (b"JLUT1" + nonce + AESGCM(master).encrypt(nonce, plaintext, f"jlu-toolkit:{name}".encode())).hex(),
        "jluk1": (b"JLUK1\x0c" + wrap_nonce + AESGCM(wrapping).encrypt(wrap_nonce, master, None)).hex(),
    }
    Path(__file__).with_name("store.json").write_text(json.dumps(data, indent=2) + "\n")
