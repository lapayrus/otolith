#!/usr/bin/env python3
"""Download pinned Otolith model assets from Hugging Face and verify their SHA-256."""

import gzip
import hashlib
import json
import os
import sys
import urllib.request

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(root, "models.json"), encoding="utf-8") as f:
    meta = json.load(f)

if len(sys.argv) < 3:
    raise SystemExit("usage: fetch-models.py DEST_DIR asset.gz [...]")
dest = sys.argv[1]
os.makedirs(dest, exist_ok=True)

for name in sys.argv[2:]:
    asset = meta["assets"][name]
    packed = os.path.join(dest, name)
    unpacked = os.path.join(dest, asset["file"])
    url = f"{meta['source']}/resolve/{meta['revision']}/models/{name}"
    if not os.path.exists(packed):
        tmp = packed + ".tmp"
        urllib.request.urlretrieve(url, tmp)
        os.replace(tmp, packed)
    digest = hashlib.sha256()
    with open(packed, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    got = digest.hexdigest()
    if got != asset["sha256"]:
        raise SystemExit(f"{name}: SHA-256 mismatch ({got} != {asset['sha256']})")
    with gzip.open(packed, "rb") as src, open(unpacked, "wb") as dst:
        for chunk in iter(lambda: src.read(1 << 20), b""):
            dst.write(chunk)
    print(f"ok {name} ({asset['compressed_size'] // 1024} KiB, sha256 verified)")
