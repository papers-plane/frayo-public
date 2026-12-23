"""Generate reproducible, synthetic test plates. No downloads or user inputs."""
import json
import math
from hashlib import sha256
from pathlib import Path
from random import Random

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parent
PLATES = ROOT.parent / "public" / "plates"
PALETTES = [((231, 186, 129), (48, 67, 78)), ((167, 188, 202), (51, 62, 77)),
            ((225, 179, 153), (48, 71, 63)), ((223, 203, 155), (74, 62, 85))]


def make_art(size, ordinal, architecture):
    width, height = size
    random = Random(ordinal + (200 if architecture else 10))
    sky, dark = PALETTES[ordinal % len(PALETTES)]
    image = Image.new("RGB", size)
    draw = ImageDraw.Draw(image)
    for y in range(height):
        amount = y / height * 0.7
        draw.line((0, y, width, y), fill=tuple(round(a * (1 - amount) + b * amount) for a, b in zip(sky, dark)))
    sun = round(height * 0.09)
    x, y = round(width * (0.22 + random.random() * 0.55)), round(height * 0.27)
    draw.ellipse((x - sun, y - sun, x + sun, y + sun), fill=(248, 218, 161))
    for layer in range(5):
        points = [(0, height), (0, round(height * (0.55 + layer * 0.086)))]
        for i in range(1, 16):
            wave = math.sin(i * 1.6 + layer) if architecture else random.uniform(-1, 1)
            points.append((round(width * i / 15), round(height * (0.52 + layer * 0.09 + wave * 0.13))))
        points.append((width, height))
        shade = 1.33 - layer * 0.14
        draw.polygon(points, fill=tuple(round(c * shade) for c in dark))
    return image


def main():
    PLATES.mkdir(parents=True, exist_ok=True)
    checksums = {}
    for name in ("Editorial", "Grid"):
        dataset = json.loads((ROOT / f"{name}.json").read_text(encoding="utf-8"))
        for photo in dataset["photos"]:
            path = PLATES / Path(photo["url"]).name
            width, height = photo["width"], photo["height"]
            full = make_art((width * 2, height * 2), photo["order"], name == "Grid")
            full_path = path.with_name(f"full-{path.name}")
            full.save(full_path, "WEBP", quality=83)
            full.resize((width, height), Image.Resampling.LANCZOS).save(path, "WEBP", quality=82)
            for artifact in (path, full_path):
                checksums[artifact.name] = sha256(artifact.read_bytes()).hexdigest()
    (ROOT / "plate-build.json").write_text(json.dumps(checksums, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
