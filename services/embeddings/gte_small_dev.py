"""Fixed public ONNX files for the disposable MATRIX-4 integration only."""
import hashlib
from pathlib import Path

REVISION = '93b36ff09519291b77d6000d2e86bd8565378086'
MODEL = f'Supabase/gte-small@{REVISION}'
FILES = {
    'config.json': (583, '00273cdfb3e05c7304d180270bdef8adae45023e7bdfc396338bdd815943dc59'),
    'tokenizer.json': (711661, 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0'),
    'tokenizer_config.json': (557, '73687f47b47aedc8bfa8712f7e6616450058f1f1bb3d5e5861f8a92964d6467a'),
    'special_tokens_map.json': (125, 'b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3'),
    'vocab.txt': (231508, '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3'),
    'onnx/model.onnx': (133093490, '398a29991324e0b383afa13375d681ced3079c83e097fb1ebd9290d7498523b3'),
}


def verify_files(root: Path):
    for name, (size, expected) in FILES.items():
        path = root / name
        if not path.is_file() or path.stat().st_size != size:
            raise RuntimeError(f'pinned model file absent or wrong size: {name}')
        digest = hashlib.sha256()
        with path.open('rb') as source:
            while chunk := source.read(1024 * 1024):
                digest.update(chunk)
        if digest.hexdigest() != expected:
            raise RuntimeError(f'pinned model checksum mismatch: {name}')
