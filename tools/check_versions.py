"""Verify independent version domains without importing project code."""
import ast
import json
import sys
import tomllib
from pathlib import Path

root = Path(__file__).resolve().parents[1]
p = root / "prototypes"
desktop = p / "desktop-ai-worker"
rust = desktop / "src-tauri"
server = p / "private-publishing"
kit = p / "theme-developer-kit"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def check(expected):
    manifest = read(rust / "src/ai_setup_manifest.json")
    actual = {
        "desktopQA": read(rust / "tauri.ai09.conf.json")["version"],
        "desktopPreview": read(rust / "tauri.personal-preview.conf.json")["version"],
        "server": tomllib.loads((server / "pyproject.toml").read_text())["project"]["version"],
        "serverMigration": max(x.name[:3] for x in (server / "migrations").glob("*.sql")),
        "library": max(x.stem[-3:] for x in (rust / "migrations").glob("library-*.sql")),
        "runtime": manifest["version"],
        "gpuRuntime": manifest["gpu"]["version"],
        "taxonomy": (rust/"src/classification.rs").read_text(encoding="utf8").split('const VERSION: &str = "')[1].split('"')[0],
    }
    for name, folder in [("desktopPackage", desktop), ("gallery", server / "visitor-web"), ("sdk", kit)]:
        actual[name] = read(folder / "package.json")["version"]
        if read(folder / "package-lock.json")["packages"][""]["version"] != actual[name]:
            raise ValueError(name + " lock mismatch")
    for name in ("semantic", "translate_query"):
        code = ast.parse((desktop / "worker" / (name + ".py")).read_text(encoding="utf8"))
        fields = {s.targets[0].id: ast.literal_eval(s.value) for s in code.body
                  if isinstance(s, ast.Assign) and isinstance(s.targets[0], ast.Name)
                  and s.targets[0].id in {"REVISION", "HASHES", "MODEL"}}
        actual[name] = fields["REVISION"]
        prefix = f"https://huggingface.co/{fields['MODEL']}/resolve/{fields['REVISION']}/"
        if {x["url"][len(prefix):]: x["sha256"] for x in manifest["files"]
                if x["url"].startswith(prefix)} != fields["HASHES"]:
            raise ValueError(name + " hash or revision mismatch")
    actual["themeAPI"] = [1, 2] if "apiMajor: 2" in (kit / "sdk/phase01.ts").read_text(encoding="utf8") else [1]
    if actual != expected:
        raise ValueError(f"Version mismatch: {actual}")
    for rel in ("LICENSE", "THIRD-PARTY-NOTICES.md", "licenses/MPL-2.0.txt", "MODEL-LICENSES.md", "SBOM.csv"):
        if not (root / rel).stat().st_size:
            raise ValueError(rel)


if __name__ == "__main__":
    versions = read(root / "versions.json")
    check(versions)
    if "--negative-test" in sys.argv:
        try:
            check(dict(versions, desktopQA="invalid"))
        except ValueError as error:
            if not str(error).startswith("Version mismatch"):
                raise
        else:
            raise RuntimeError("Version gate accepted a broken fixture")
    print("Version and notice checks passed")
