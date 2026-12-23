"""Explicit model provisioning. The desktop application never invokes this script."""
import argparse
import hashlib
import os
from pathlib import Path
import runpy
import shutil
import tempfile
from urllib.request import urlopen

spec = runpy.run_path(str(Path(__file__).with_name("semantic.py")))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def prepare(source=None):
    root = spec["model_dir"]()
    root.mkdir(parents=True, exist_ok=True)
    spec["check_revision"](root)
    if source:
        spec["check_revision"](source)
    for name, expected in spec["HASHES"].items():
        path = root / name
        if path.exists():
            if digest(path) != expected:
                raise RuntimeError("Existing file failed verification: "+name)
            print(name, "verified")
            continue
        url = f"https://huggingface.co/{spec['MODEL']}/resolve/{spec['REVISION']}/{name}"
        if not source:
            print("Downloading", url, flush=True)
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as stream:
            temporary = Path(stream.name)
        try:
            with ((source / name).open("rb") if source else urlopen(url, timeout=120)) as response, temporary.open("wb") as stream:
                shutil.copyfileobj(response, stream, length=1024*1024)
            if digest(temporary) != expected:
                raise RuntimeError("Invalid downloaded file: "+name)
            os.replace(temporary,path)
        finally:
            temporary.unlink(missing_ok=True)
    marker = root / "REVISION"
    if not marker.exists():
        with marker.open("x", encoding="ascii") as stream:
            stream.write(spec["REVISION"])
    print("Model verified in",root)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--from-dir", type=Path, help="Copy missing files locally, never download")
    prepare(parser.parse_args().from_dir)
