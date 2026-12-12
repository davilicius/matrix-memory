#!/usr/bin/env python3
"""Fetch only pinned public ONNX model files into a disposable CI directory."""
import hashlib
import os
from pathlib import Path
import sys
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'services' / 'embeddings'))
from gte_small_dev import FILES, REVISION


def main():
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise SystemExit("This download is limited to disposable GitHub Actions")
    root = Path(os.environ["MATRIX4_MODEL_DIR"]) / "gte-small"
    total = 0
    for name, (size, expected) in FILES.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        url = f"https://huggingface.co/Supabase/gte-small/resolve/{REVISION}/{name}"
        digest = hashlib.sha256()
        seen = 0
        with urlopen(url, timeout=45) as response, target.open("wb") as output:
            while chunk := response.read(1024 * 1024):
                seen += len(chunk)
                total += len(chunk)
                if seen > size or total > 135_000_000:
                    raise RuntimeError("model download exceeded fixed bound")
                digest.update(chunk)
                output.write(chunk)
        if seen != size or digest.hexdigest() != expected:
            target.unlink(missing_ok=True)
            raise RuntimeError(f"pin mismatch: {name}")
        print(f"verified {name}: {seen} bytes")
    print(f"model revision {REVISION}; exact files verified; no remote code")


if __name__ == "__main__":
    main()
