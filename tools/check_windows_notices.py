"""Match the bundled notices and Windows SBOM entries to the public lockfiles."""
import csv
import json
import tomllib
from pathlib import Path

root = Path(__file__).resolve().parents[1]
desktop = root / "prototypes/desktop-ai-worker"
rust = desktop / "src-tauri"
cargo = tomllib.loads((rust / "Cargo.lock").read_text(encoding="utf8"))["package"]
npm = json.loads((desktop / "package-lock.json").read_text(encoding="utf8"))["packages"]
legal = rust / "legal"
for name in ("WINDOWS-THIRD-PARTY-SUPPLEMENT.txt", "WINDOWS-SBOM.csv"):
    if (legal / name).read_bytes() != (root / "licenses/alpha7" / name).read_bytes():
        raise ValueError(f"Review changed dependency notices: {name}")
locked = {("cargo", pkg["name"], pkg["version"], pkg["checksum"]) for pkg in cargo if "checksum" in pkg}
locked.update(("npm", path.split("node_modules/")[-1], pkg["version"], pkg["integrity"])
              for path, pkg in npm.items() if "integrity" in pkg)
with (legal / "WINDOWS-SBOM.csv").open(encoding="utf8", newline="") as f:
    rows = list(csv.DictReader(f))
if not rows:
    raise ValueError("Empty SBOM")
copying = (root / "COPYING.md").read_text(encoding="utf8")
for row in rows:
    key = tuple(row[k] for k in ("ecosystem", "name", "version", "hash"))
    if not row["license"] or key not in locked:
        raise ValueError(f"Missing license or stale dependency: {key[:3]}")
    if key[0] == "cargo" and "MPL" in row["license"] and row["hash"] not in copying:
        raise ValueError(f"Missing source checksum for {key[1]}")
print(f"Verified {len(rows)} SBOM records")
