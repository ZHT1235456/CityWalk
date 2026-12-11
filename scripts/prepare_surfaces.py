"""Fetch and verify the small, locally packaged CC0 surface maps from Poly Haven."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
from PIL import Image, ImageFile

ImageFile.MAXBLOCK = 8 * 1024 * 1024

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "public/assets/surfaces"
CACHE = ROOT / ".cache/source/surfaces"
ASSETS = {
    "stone": "pavement_02",
    "asphalt": "aerial_asphalt_01",
    "grass": "leafy_grass",
    "gravel": "gravel_floor",
}


def fetch(url, path):
    subprocess.run(
        [
            "curl.exe",
            "-fsSL",
            "--retry",
            "3",
            "-A",
            "CityWalk asset preparation",
            url,
            "-o",
            str(path),
        ],
        check=True,
    )


def prepare(item):
    label, asset = item
    index = CACHE / (asset + ".json")
    if not index.is_file():
        fetch("https://api.polyhaven.com/files/" + asset, index)
    source = json.loads(index.read_bytes())
    for name, aliases in {
        "color": ("diff", "diffuse", "color"),
        "normal": ("nor_gl",),
        "rough": ("rough", "roughness"),
    }.items():
        key = next(k for k in source if k.lower() in aliases)
        formats = source[key]["1k"]
        file = formats.get("jpg", formats.get("png"))
        original = CACHE / (label + "-" + name + "." + file["url"].split(".")[-1])
        if (
            not original.exists()
            or hashlib.md5(original.read_bytes()).hexdigest() != file["md5"]
        ):
            fetch(file["url"], original)
        assert hashlib.md5(original.read_bytes()).hexdigest() == file["md5"]
        with Image.open(original) as image:
            if name == "normal":
                # Normal X/Y are independent data channels. Keep full chroma resolution.
                image.convert("RGB").save(
                    DEST / (label + "-normal.jpg"),
                    quality=93,
                    subsampling=0,
                    optimize=True,
                )
            else:
                image.convert("RGB").save(
                    DEST / (label + "-" + name + ".webp"), quality=86, method=6
                )

    return asset


if __name__ == "__main__":
    CACHE.mkdir(parents=True, exist_ok=True)
    DEST.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        print(list(pool.map(prepare, ASSETS.items())))
