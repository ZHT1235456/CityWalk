"""Build the self-contained lighting study with the project's renderer and local assets."""

import base64
import gzip
import html
import io
import json
import math
import subprocess
import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
from backend.engine import Engine  # noqa: E402

ASSETS = ROOT / "public/assets"


def read(name):
    return json.loads((ASSETS / name).read_bytes())


def block_data():
    circuit = read("city/circuit.json")
    robot = read("walker.json")
    dem = read("city/district.json")["dem"]
    dem["values"] = [0.0] * len(dem["values"])
    sim = Engine(dict(dem=dem, circuit=circuit, solids=[]), robot)
    joints = [joint["name"] for joint in robot["joints"] if joint["type"] != "fixed"]
    samples = []
    for k in range(64):
        phase = k / 64
        station = 27 + 1.13 * phase
        origin, heading = sim.world.route.sample(station)
        pose = sim.motion.pose(
            sim.model,
            sim.world,
            sim.scene,
            station,
            0,
            phase,
            1.13,
            heading,
            "forward",
            0.98,
        )
        ex, ny, _ = pose["position"]
        sway = (ny - origin[1]) * math.cos(heading) - (ex - origin[0]) * math.sin(
            heading
        )
        values = [
            pose["baseHeight"],
            sway,
            *pose["rotation"][:2],
            pose["rotation"][2] - heading,
            *[pose["jointStates"][name] for name in joints],
        ]
        samples.append([round(value, 5) for value in values])
    return dict(
        bays=circuit["frontage"]["bays"], joints=joints, samples=samples, stride=1.13
    )


def pack():
    result = {}

    def add(name, data, mime):
        result[name] = [mime, base64.b64encode(gzip.compress(data, mtime=0)).decode()]

    for path in (
        "robots/pm01-edu.glb",
        "people/portraits.glb",
        "people/portraits.webp",
        "walker.json",
    ):
        mime = (
            "model/gltf-binary"
            if path.endswith("glb")
            else "image/webp"
            if path.endswith("webp")
            else "application/json"
        )
        add(Path(path).name, (ASSETS / path).read_bytes(), mime)
    for kind in ("stone", "asphalt", "grass"):
        for channel in ("color",) if kind == "grass" else ("color", "normal"):
            name = kind + "-" + channel
            src = (
                ASSETS
                / "surfaces"
                / (name + (".webp" if channel == "color" else ".jpg"))
            )
            image = Image.open(src).convert("RGB")
            side = 256 if kind == "grass" else 512
            image.thumbnail((side, side), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            image.save(out, "WEBP", quality=86)
            add(name + ".webp", out.getvalue(), "image/webp")
    return result


def build():
    launch = """
const fs = require('node:fs')
const {createRequire} = require('node:module')
const vite = createRequire(fs.realpathSync('node_modules/vite/package.json'))
const result = vite('esbuild').buildSync({entryPoints:['scripts/block-preview/main.ts'],
  bundle:true,format:'iife',minify:true,legalComments:'none',write:false,target:'es2022'})
process.stdout.write(result.outputFiles[0].text)
"""
    script = subprocess.run(
        ["node", "-e", launch], cwd=ROOT, check=True, stdout=subprocess.PIPE
    ).stdout.decode()
    body = (HERE / "shell.html").read_text(encoding="utf8")
    body = body.replace(
        "<!-- DATA -->",
        json.dumps(block_data(), ensure_ascii=False, separators=(",", ":")),
    )
    body = body.replace("<!-- ASSETS -->", json.dumps(pack(), separators=(",", ":")))
    license_file = ROOT / "public/licenses.html"
    import re

    licenses = re.findall(
        r"<h2>(.*?)</h2>\s*<pre>(.*?)</pre>",
        license_file.read_text(encoding="utf8"),
        re.S,
    )
    robot_license = next(
        html.unescape(t)
        for k, t in licenses
        if "PM01" in k or "3-Clause" in k and "EngineAI" in t
    )
    notices = [("PM01-EDU", robot_license)]
    notices += [(k, html.unescape(t)) for k, t in licenses if "ODbL" in k or "CC0" in k]
    for name in ("three", "fflate"):
        notices.append(
            (
                name,
                (ROOT / "node_modules" / name / "LICENSE").read_text(encoding="utf8"),
            )
        )
    body = body.replace(
        "<!-- LICENSES -->",
        "".join(
            "<h3>" + name + "</h3><pre>" + html.escape(t) + "</pre>"
            for name, t in notices
        ),
    )
    body = body.replace("/* BUNDLE */", script.replace("</script", r"<\/script"))
    output = ROOT / "docs/街区光影预览.html"
    output.write_text(body, encoding="utf8")
    print(output, output.stat().st_size, flush=True)


if __name__ == "__main__":
    build()
