"""Open the standalone study through file://, exercise its controls, and film its live render."""

import base64
import json
import shutil
import tempfile
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OBSERVE = """
window.__THREE_DEVTOOLS__ = new EventTarget()
window.__THREE_DEVTOOLS__.addEventListener('observe',({detail:r})=>{
  if (!r.isWebGLRenderer) return
  const draw=r.render.bind(r)
  window.studyDraws=0;window.studyRenderer=r
  r.render=(world,cam)=>{
    if(!window.studyWorld && world.children.some(n=>n.name==='Walking robot')) {
      window.studyWorld=world;window.walker=world.getObjectByName('Walking robot')
    }
    if (world===window.studyWorld) {window.studyCamera=cam;window.studyDraws++}
    const result=draw(world,cam)
    if(r.getRenderTarget()===null && window.recordFrame) window.recordFrame(r.domElement)
    return result
  }
})
"""


def check():
    demo = ROOT / "docs/街区光影预览.html"
    with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
        isolated = Path(folder) / demo.name
        shutil.copyfile(demo, isolated)
        browser = pw.chromium.launch(
            channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"]
        )
        page = browser.new_page(
            viewport={"width": 1440, "height": 810},
            offline=True,
            reduced_motion="reduce",
        )
        page.add_init_script(OBSERVE)
        errors, outside = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on(
            "console",
            lambda m: errors.append(m.text[:450]) if m.type == "error" else None,
        )
        page.on(
            "request",
            lambda r: outside.append(r.url)
            if r.url.startswith(("http:", "https:"))
            else None,
        )
        page.goto(isolated.as_uri())
        page.wait_for_function(
            "window.walker && !document.querySelector('nav').hidden", timeout=60000
        )

        def click(name):
            page.get_by_role("button", name=name, exact=True).click()
            page.evaluate(
                "()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))"
            )

        def shot():
            return Image.open(BytesIO(page.screenshot())).convert("RGB")

        def difference(a, b):
            return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean) / 3

        def pose():
            return page.evaluate("walker.position.toArray()")

        assert page.get_by_role("button", name="继续行走").is_visible()
        initial = pose()
        dusk = shot()
        click("日光")
        day = shot()
        assert difference(dusk, day) > 9 and initial == pose()
        click("暮色")
        click("跟随")
        follow = shot()
        assert difference(dusk, follow) > 20
        click("第一人称")
        assert page.evaluate("studyCamera.name==='Robot head camera'")
        eye = shot()
        assert difference(eye, follow) > 20
        click("复位镜头")
        assert (
            page.locator('[data-view="block"]').get_attribute("aria-pressed") == "true"
        )
        original = page.evaluate("studyCamera.position.toArray()")
        page.mouse.move(580, 270)
        page.mouse.down()
        page.mouse.move(725, 300, steps=8)
        page.mouse.up()
        page.wait_for_timeout(520)
        assert original != page.evaluate("studyCamera.position.toArray()")
        page.mouse.wheel(0, -170)
        page.wait_for_timeout(210)
        click("复位镜头")
        click("继续行走")
        fps = page.evaluate("""async()=>{
          const begin=performance.now(),draws=studyDraws;await new Promise(r=>setTimeout(r,2600));
          return Math.round(1000*(studyDraws-draws)/(performance.now()-begin))
        }""")
        assert fps > 0 and initial != pose()
        movie = page.evaluate("""()=>new Promise(resolve=>{
          const out=document.createElement('canvas');out.width=1008;out.height=567
          const ctx=out.getContext('2d',{alpha:false}),records=[];let last=0
          window.recordFrame=canvas=>{
            const now=performance.now()
            if(now-last<100)return
            last=now;ctx.drawImage(canvas,0,0,out.width,out.height)
            records.push([now,out.toDataURL('image/jpeg',.94).split(',')[1]])
            if(records.length===28){window.recordFrame=null;resolve(records)}
          }
        })""")
        stills = [
            Image.open(BytesIO(base64.b64decode(data))).convert("RGB")
            for _, data in movie
        ]
        assert difference(stills[0], stills[-1]) > 3
        delays = [
            max(30, round(movie[i + 1][0] - movie[i][0])) for i in range(len(movie) - 1)
        ]
        stills[0].save(
            ROOT / "docs/街区光影实景.webp",
            save_all=True,
            append_images=stills[1:],
            duration=delays + [delays[-1]],
            loop=0,
            quality=88,
            method=4,
        )
        click("暂停行走")
        stopped = pose()
        page.wait_for_timeout(350)
        assert pose() == stopped
        click("操作与资源说明")
        assert page.get_by_role("dialog").is_visible()
        click("关闭")
        page.set_viewport_size({"width": 390, "height": 844})
        for name in [
            "继续行走",
            "街区",
            "跟随",
            "第一人称",
            "日光",
            "暮色",
            "复位镜头",
        ]:
            bounds = page.get_by_role("button", name=name, exact=True).bounding_box()
            assert bounds and bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= 390
        click("跟随")
        click("日光")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        gpu = page.evaluate("""()=>{const gl=studyRenderer.getContext(),ext=gl.getExtension('WEBGL_debug_renderer_info')
          return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)}""")
        assert not outside and not errors, (outside, errors)
        metrics = dict(
            bytes=isolated.stat().st_size,
            frameRate=fps,
            resolution="1440×810",
            sampleSeconds=2.6,
            gpu=gpu,
            daylightDifference=round(difference(dusk, day), 1),
            frames=len(movie),
            externalRequests=len(outside),
        )
        out = ROOT / ".cache/qa/block-preview.json"
        out.parent.mkdir(exist_ok=True, parents=True)
        out.write_text(
            json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf8"
        )
        print(json.dumps(metrics, ensure_ascii=False), flush=True)
        browser.close()


if __name__ == "__main__":
    check()
