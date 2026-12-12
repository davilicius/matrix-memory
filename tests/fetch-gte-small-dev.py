#!/usr/bin/env python3
"""Fetch only pinned public ONNX model files into a disposable CI directory."""
import hashlib
import os
from pathlib import Path
from urllib.request import urlopen

REVISION = "93b36ff09519291b77d6000d2e86bd8565378086"
FILES = {
    "config.json": (583, "00273cdfb3e05c7304d180270bdef8adae45023e7bdfc396338bdd815943dc59"),
    "tokenizer.json": (711661, "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"),
    "tokenizer_config.json": (557, "73687f47b47aedc8bfa8712f7e6616450058f1f1bb3d5e5861f8a92964d6467a"),
    "special_tokens_map.json": (125, "b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3"),
    "vocab.txt": (231508, "07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3"),
    "onnx/model.onnx": (133093490, "398a29991324e0b383afa13375d681ced3079c83e097fb1ebd9290d7498523b3"),
}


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
