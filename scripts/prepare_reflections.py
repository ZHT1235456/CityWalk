"""Bake window reflections from the district and wall grain from its CC0 paving scan."""

import base64
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO

import numpy as np
from PIL import Image, ImageFilter, ImageOps
from playwright.sync_api import sync_playwright
from verify_scene import ROOT, QuietFiles


def stone_grain():
    # Sample the interior of one flagstone without its mortar. A mirrored repeat
    # keeps the mineral grain continuous across the edges of a cladding panel.
    with Image.open(ROOT / "public/assets/surfaces/stone-color.webp") as image:
        scale = image.width / 250
        stone = image.convert("L").crop(tuple(round(v * scale) for v in (6, 8, 55, 62)))
    patch = ImageOps.autocontrast(
        stone.resize((160, 160), Image.Resampling.LANCZOS), cutoff=1
    )
    tile = Image.new("L", (320, 320))
    tile.paste(patch, (0, 0))
    tile.paste(ImageOps.mirror(patch), (160, 0))
    tile.paste(ImageOps.flip(tile.crop((0, 0, 320, 160))), (0, 160))
    tile.save(ROOT / "public/assets/city/stone-grain.webp", quality=86)


def bake(page, height, name):
    width = 1024
    y, x = np.mgrid[: width // 2, :width]
    longitude = ((x + 0.5) / width - 0.5) * 2 * np.pi
    latitude = (0.5 - (y + 0.5) / (width // 2)) * np.pi
    rays = np.stack(
        [
            np.cos(longitude) * np.cos(latitude),
            np.sin(latitude),
            np.sin(longitude) * np.cos(latitude),
        ],
        axis=-1,
    )
    pano = np.zeros((*x.shape, 3), dtype=np.uint8)
    for axis in range(3):
        for side in (-1, 1):
            front = np.eye(3)[axis] * side
            up = np.array([0, 0, -side] if axis == 1 else [0, 1, 0])
            right = np.cross(front, up)
            mask = (np.argmax(np.abs(rays), axis=-1) == axis) & (
                rays[..., axis] * side > 0
            )
            direction = rays[mask]
            data = page.evaluate(
                """({front,up,height})=>{
              const camera=testMainCamera.clone(), canvas=testRenderer.domElement
              camera.position.set(height < 10 ? -238 : -112,height,height < 10 ? -254 : -259)
              camera.up.set(...up);camera.lookAt(camera.position.clone().add(camera.position.clone().set(...front)))
              camera.fov=90;camera.aspect=canvas.width/canvas.height
              camera.updateProjectionMatrix();camera.updateMatrixWorld()
              testDraw(testScene,camera)
              const face=document.createElement('canvas');face.width=face.height=400
              face.getContext('2d').drawImage(canvas,(canvas.width-canvas.height)/2,0,canvas.height,canvas.height,0,0,400,400)
              return face.toDataURL('image/png').split(',')[1]
            }""",
                dict(front=front.tolist(), up=up.tolist(), height=height),
            )
            face = np.array(Image.open(BytesIO(base64.b64decode(data))).convert("RGB"))
            size = face.shape[0]
            depth = direction @ front
            col = np.clip((0.5 + 0.5 * (direction @ right) / depth) * size, 0, size - 1)
            row = np.clip((0.5 - 0.5 * (direction @ up) / depth) * size, 0, size - 1)
            pano[mask] = face[row.astype(int), col.astype(int)]
    out = ROOT / f"public/assets/city/{name}.webp"
    Image.fromarray(pano).filter(ImageFilter.GaussianBlur(1.15)).save(out, quality=85)
    print(out.name, out.stat().st_size, flush=True)


if __name__ == "__main__":
    stone_grain()
    server = ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(QuietFiles, directory=ROOT / "dist")
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="msedge", args=["--enable-webgl"])
            page = browser.new_page(viewport=dict(width=900, height=680))
            page.add_init_script(path=ROOT / "scripts/inspect-shell.js")
            page.goto(f"http://127.0.0.1:{server.server_port}")
            page.wait_for_function("window.testHeadCamera", timeout=120000)
            # Capture the static city only, excluding the robot and navigation overlays.
            page.evaluate("""() => {
              const groups=testScene.children.filter(o=>o.isGroup)
              for (const g of groups) {
                if (!g.getObjectByName('Building facades') && !g.children.some(o=>o.isMesh && !o.isInstancedMesh && o.geometry.attributes.uv)) g.visible=false
              }
              testRobot.visible=false
            }""")
            bake(page, 8.4, "street-light")
            bake(page, 46, "upper-light")
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
