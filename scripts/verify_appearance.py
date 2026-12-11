"""Check startup before JS, recovery, first draw and the walkers in the actual city."""

import argparse
import base64
import json
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright
from verify_scene import ROOT, QA, QuietFiles


ANGLES = [
    ("P-6", -0.33),
    ("P-7", 0.86),
    ("P-0", -0.59),
    ("P-8", 1.37),
    ("P-115", 0.07),
    ("P-6", 1.57),
]


def face_views(page, before, previous):
    sheet = Image.new("RGB", (1152, 768))
    for i, (actor, angle) in enumerate(ANGLES):
        png = page.evaluate("v=>facePortrait(v)", {"id": actor, "angle": angle})
        with Image.open(BytesIO(base64.b64decode(png))) as face:
            sheet.paste(face, (384 * (i % 3), 384 * (i // 3)))
    sheet.save(QA / ("faces-before.png" if before else "faces-current.png"))
    if previous is None:
        return
    with Image.open(previous) as old:
        assert old.size == sheet.size
        # Fixed lenses and street lighting. Label each row outside the image.
        proof = Image.new("RGB", (1152, 856), (245, 243, 237))
        ink = ImageDraw.Draw(proof)
        font = ImageFont.truetype("msyh.ttc", 22)
        for i, (view, label) in enumerate(((old, "上一版"), (sheet, "本版"))):
            y = i * 428
            ink.text((18, y + 6), label, font=font, fill=(46, 45, 40))
            proof.paste(view.crop((0, 0, 1152, 384)), (0, y + 44))
        proof.save(ROOT / "docs/faces.webp", quality=92)


def run(before=False, previous=None):
    server = ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(QuietFiles, directory=ROOT / "dist")
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"]
            )
            page = browser.new_page(viewport=dict(width=1280, height=768))
            page.add_init_script(path=ROOT / "scripts/inspect-shell.js")
            page.add_init_script(path=ROOT / "scripts/inspect-appearance.js")
            page.add_init_script("""const B=Worker;window.Worker=class extends B{
              constructor(...args){super(...args);window.engine=this;this.addEventListener('message',e=>{
                if(e.data.type==='frame')window.f=e.data.data
              })}}""")
            if not before:
                pending = []
                page.route("**/assets/index-*.js", lambda route: pending.append(route))
                page.goto(url, wait_until="commit")
                status = page.get_by_role("status")
                status.wait_for()
                assert page.evaluate(
                    "document.querySelector('#root').inert && !window.f"
                )
                cdp = page.context.new_cdp_session(page)

                def startup_image():
                    # CDP can capture the initial HTML while the app module is still pending.
                    data = cdp.send(
                        "Page.captureScreenshot",
                        {
                            "format": "png",
                            "clip": {
                                "x": 394,
                                "y": 226,
                                "width": 492,
                                "height": 316,
                                "scale": 1,
                            },
                        },
                    )
                    return Image.open(BytesIO(base64.b64decode(data["data"]))).convert(
                        "RGB"
                    )

                page.evaluate(
                    "window.sweep=document.querySelector('.sweep').getAnimations()[0];sweep.pause();sweep.currentTime=0"
                )
                frames = []
                for t in range(0, 4800, 200):
                    page.evaluate(
                        "t=>{sweep.currentTime=t; return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))}",
                        t,
                    )
                    frames.append(startup_image())
                assert ImageChops.difference(frames[0], frames[9]).getbbox()
                frames[0].save(
                    ROOT / "docs/startup.webp",
                    save_all=True,
                    append_images=frames[1:],
                    duration=200,
                    loop=0,
                    quality=92,
                )
                page.emulate_media(reduced_motion="reduce")
                assert page.evaluate(
                    "document.querySelector('.sweep').getAnimations().length === 0"
                )
                page.emulate_media(reduced_motion="no-preference")
                page.route(
                    "**/assets/city/district.json",
                    lambda route: route.fulfill(status=503, body="Unavailable"),
                )
                assert len(pending) == 1
                pending[0].continue_()
                retry = page.locator("#startup").get_by_role("button", name="重新载入")
                retry.wait_for()
                assert "地图" in status.inner_text()
                page.unroute("**/assets/index-*.js")
                page.unroute("**/assets/city/district.json")
                retry.click()
            else:
                page.goto(url)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "console",
                lambda m: errors.append(m.text) if m.type == "error" else None,
            )
            page.wait_for_function(
                "window.testHeadCamera && window.f && !document.getElementById('startup')",
                timeout=120000,
            )
            assert page.evaluate("!document.querySelector('#root').inert")
            page.evaluate("engine.postMessage({type:'pause'})")
            page.evaluate("engine.postMessage({type:'seek',value:2.2})")
            page.wait_for_function("f.timestamp===2.2")
            page.wait_for_timeout(370)
            shots = {}
            for view in ("clothes", "face", "braid", "hand", "grip", "elder"):
                data = page.evaluate("v=>streetPortrait(v)", view)
                shots[view] = Image.open(BytesIO(base64.b64decode(data))).convert("RGB")
            comparison = Image.new("RGB", (420 * 3, 420 * 2))
            for i, im in enumerate(shots.values()):
                comparison.paste(im, (420 * (i % 3), 420 * (i // 3)))
            comparison.save(
                QA / ("people-before.jpg" if before else "people-after.jpg"), quality=92
            )
            if not before:
                counts = page.evaluate("""()=>{
                  const count=name=>testScene.getObjectByName(name).count
                  const faces=[]
                  testScene.traverse(m=>{if(m.userData.walkerFace) faces.push(m)})
                  const near=faces.filter(m=>m.userData.detail===0)
                  const pairs=near.map(m=>[m,faces.find(f=>f.userData.detail===1&&m.userData.walkerFace===f.userData.walkerFace)])
                  const sum=meshes=>meshes.reduce((s,m)=>s+m.count,0)
                  const geometry=near.find(m=>m.userData.braided).geometry
                  const atlas=near[0].material.map
                  return {people:sum(faces),near:sum(near),braids:sum(faces.filter(m=>m.userData.braided)),
                          profiles:pairs.map(([m,f])=>({name:m.userData.walkerFace,people:m.count+f.count,
                            triangles:[m.geometry.index.count/3,f.geometry.index.count/3]})),
                          atlas:[atlas.image.width,atlas.image.height],
                          shareAtlas:faces.every(m=>m.material.map===atlas),
                          dogs:count('Walking dogs'),
                          grips:count('Leash grips'),left:count('Left relaxed hands'),right:count('Right relaxed hands'),
                          headVertices:geometry.attributes.position.count,headIndices:geometry.index.count}
                }""")
                assert counts["headVertices"] < counts["headIndices"] * 0.45, counts
                assert len(counts["profiles"]) == 5 and all(
                    p["people"] > 0 and 0 < p["triangles"][1] < 0.35 * p["triangles"][0]
                    for p in counts["profiles"]
                ), counts
                assert 0 < counts["near"] < counts["people"], counts
                assert counts["shareAtlas"] and counts["atlas"] == [2048, 2048], counts
                assert (
                    0 < counts["braids"] < counts["people"]
                    and counts["dogs"] == counts["grips"] > 0
                ), counts
                assert (
                    counts["left"]
                    == counts["people"]
                    == counts["right"] + counts["grips"]
                ), counts
                (QA / "appearance.json").write_text(
                    json.dumps(counts, indent=2), encoding="utf8"
                )
                comparison.save(ROOT / "docs/pedestrians.webp", quality=89)
                print(counts, flush=True)
            face_views(page, before, previous)
            assert not errors, errors
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--before", action="store_true")
    parser.add_argument(
        "--compare-with",
        type=Path,
        help="Previous 3 by 2 face capture from the same poses",
    )
    args = parser.parse_args()
    run(args.before, args.compare_with)
