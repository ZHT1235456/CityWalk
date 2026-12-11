"""Exercise the production follow camera and light controls along the real circuit."""

import json
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright

from verify_scene import QA, ROOT, QuietFiles


def difference(a, b):
    delta = ImageChops.difference(a.convert("RGB"), b.convert("RGB"))
    return round(sum(ImageStat.Stat(delta).mean) / 3, 2)


def check():
    QA.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(QuietFiles, directory=ROOT / "dist")
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"]
            )
            page = browser.new_page(viewport=dict(width=1440, height=810))
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "console",
                lambda m: errors.append(m.text[:750]) if m.type == "error" else None,
            )
            page.add_init_script(path=ROOT / "scripts/inspect-shell.js")
            page.add_init_script("""const Base = Worker; window.Worker = class extends Base {
              constructor(...args){super(...args); window.engine=this; this.addEventListener('message',e=>{
                if(e.data.type==='frame')window.f=e.data.data})}
            }""")
            page.goto(f"http://127.0.0.1:{server.server_port}")
            page.wait_for_function(
                "window.testHeadCamera && !document.getElementById('startup')",
                timeout=120000,
            )
            click = lambda name: page.get_by_role(
                "button", name=name, exact=True
            ).click()
            click("暂停")
            shots = {}
            for name, t in (
                ("street", 2.0),
                ("shops", 83.0),
                ("passage", 111.9),
                ("residential-view", 483.0),
                ("park", 1280.0),
            ):
                page.evaluate("t=>engine.postMessage({type:'seek',value:t})", t)
                page.wait_for_function(
                    "t=>window.f && f.timestamp===t && f.status==='paused'",
                    arg=t,
                    timeout=360000,
                )
                page.wait_for_timeout(280)
                screens, eyes = {}, {}
                for light in ("日光", "暮色"):
                    click(light)
                    page.wait_for_timeout(250)
                    screen = Image.open(BytesIO(page.screenshot())).convert("RGB")
                    eyes[light] = Image.open(
                        BytesIO(page.locator(".eye-view").screenshot())
                    ).convert("RGB")
                    screens[light] = screen.crop((340, 100, 1080, 723))
                    screen.save(QA / f"district-{name}-{light}.webp", quality=89)
                main = difference(*screens.values())
                eye = difference(*eyes.values())
                assert main > 4 and eye > 2, (name, main, eye)
                eye_before = page.evaluate(
                    "document.querySelector('.eye-view').toDataURL()"
                )
                click("自由")
                page.mouse.move(710, 430)
                page.mouse.down()
                page.mouse.move(825, 460, steps=7)
                page.mouse.up()
                page.wait_for_timeout(240)
                assert (
                    page.evaluate("document.querySelector('.eye-view').toDataURL()")
                    == eye_before
                )
                click("街区")
                click("继续")
                row = page.evaluate("""() => new Promise(resolve=>{
                  let first=null, count=0, travel=f.navigation.station;
                  const sizes=new Set(), camera=testMainCamera;
                  const measure=now=>{
                    first??=now;
                    sizes.add(testRenderer.domElement.width+'x'+testRenderer.domElement.height);
                    if(now-first<2400){count++;requestAnimationFrame(measure);return}
                    const chest=testChest.getWorldPosition(camera.position.clone());
                    const ndc=chest.clone().project(camera);
                    resolve({fps:Math.round(1000*count/(now-first)),sizes:[...sizes],station:f.navigation.station,
                      movement:f.navigation.station-travel,subject:[ndc.x,ndc.y,ndc.z],
                      eyeDistance:camera.position.distanceTo(chest)})
                  };requestAnimationFrame(measure)
                })""")
                click("暂停")
                assert (
                    row["fps"] > 0 and row["movement"] > 0.1 and len(row["sizes"]) == 1
                ), row
                assert (
                    all(abs(v) < 0.88 for v in row["subject"][:2])
                    and row["subject"][2] < 1
                ), row
                assert row["eyeDistance"] > 2, row
                row.update(dayDuskMain=main, dayDuskEye=eye)
                shots[name] = row
                print(name, row, flush=True)
            roofs = page.evaluate(
                """()=>Object.fromEntries(['Roof headhouses','Roof cooling plants','Roof collectors','Apartment balconies'].map(n=>[n,testScene.getObjectByName(n)?.count]))"""
            )
            assert all(v and v > 5 for v in roofs.values()), roofs
            assert not errors, errors
            (QA / "district-v037.json").write_text(
                json.dumps(
                    dict(shots=shots, details=roofs), ensure_ascii=False, indent=2
                ),
                encoding="utf8",
            )
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    check()
