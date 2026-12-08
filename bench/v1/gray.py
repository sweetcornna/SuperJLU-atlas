"""为 atlas-core 假宿主预先解码验证码样本为 8-bit 灰度（Pillow），输出 {sha1: {width,height,pixels(base64)}}。"""
import base64
import hashlib
import io
import json
import pathlib
import sys

from PIL import Image

root = pathlib.Path(sys.argv[1])
out = {}
for p in sorted((root / "tests/fixtures/captcha_solve").glob("*.jpg")) + [root / "tests/fixtures/sample_captcha.jpg"]:
    raw = p.read_bytes()
    im = Image.open(io.BytesIO(raw)).convert("L")
    out[hashlib.sha1(raw).hexdigest()] = {"width": im.width, "height": im.height, "pixels": base64.b64encode(im.tobytes()).decode()}
print(json.dumps(out))
