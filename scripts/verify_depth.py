"""Verify metric depth against known surfaces and against the recorded navigation samples."""

import json
import math
import threading
from functools import partial
from http.server import ThreadingHTTPServer

from playwright.sync_api import expect, sync_playwright
from verify_scene import QA, ROOT, QuietFiles


def check(page, url):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on(
        "console", lambda m: errors.append(m.text[:800]) if m.type == "error" else None
    )
    page.add_init_script(path=ROOT / "scripts/inspect-shell.js")
    page.add_init_script("""const Base=Worker; window.Worker=class extends Base {
        constructor(...args) { super(...args); window.engine=this;
        this.addEventListener('message', e=>{if(e.data.type==='frame')window.f=e.data.data}) }
    }""")

    def seek(t):
        page.evaluate("t => engine.postMessage({type:'seek',value:t})", t)
        page.wait_for_function("t => window.f.timestamp===t", arg=t)
        page.wait_for_timeout(360)

    def ready():
        page.wait_for_function(
            """() => {
          const value=document.querySelector('.depth-reading output')?.textContent
          return !!value && value !== '—'
        }""",
            timeout=15000,
        )

    def click_point(x, y):
        box = canvas.bounding_box()
        page.mouse.click(box["x"] + x * box["width"], box["y"] + y * box["height"])
        pos = page.locator(".depth-probe").evaluate(
            "p=>[parseFloat(p.style.left)/100,parseFloat(p.style.top)/100]"
        )
        return reading.inner_text(), pos

    page.goto(url)
    page.wait_for_function(
        "window.testHeadCamera && window.f?.status==='running'", timeout=120000
    )
    page.evaluate("engine.postMessage({type:'pause'})")
    seek(33)
    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    button("深度图").click()
    source, reading = page.get_by_label("深度来源"), page.get_by_label("测点距离")
    canvas = page.locator(".depth-view")
    ready()
    real = canvas.evaluate("c=>c.toDataURL()")
    assert canvas.evaluate("c=>[c.width,c.height]") == [384, 216]
    assert source.input_value() == "surface"
    assert page.evaluate("""() => {
      const a=testSurfaceCamera,b=testHeadCamera;
      return a.position.distanceTo(b.getWorldPosition(b.position.clone()))<1e-5 &&
        1-Math.abs(a.quaternion.dot(b.getWorldQuaternion(b.quaternion.clone())))<1e-6
    }""")
    button("日光").click()
    button("俯视").click()
    source.select_option("navigation")
    ready()
    stopped = page.evaluate("surfacePasses")
    scan = page.evaluate("f.perception.depth")
    assert canvas.evaluate("c=>[c.width,c.height]") == [49, 9]
    raw = []
    for code in (min(scan["bytes"]), 255):
        i = scan["bytes"].index(code)
        result, (u, v) = click_point((i % 49 + 0.5) / 49, (i // 49 + 0.5) / 9)
        sample = scan["bytes"][int(v * 9) * 49 + int(u * 49)]
        assert sample == code
        if code == 255:
            assert result == "无回波"
        else:
            assert abs(float(result.split()[0]) - scan["range"] * code / 255) < 0.051
        raw.append(result)
    assert page.evaluate("surfacePasses") == stopped
    source.select_option("surface")
    ready()
    assert canvas.evaluate("c=>c.toDataURL()") == real, (
        "Lighting or main camera altered ranges"
    )

    # The target scene goes through the very same logarithmic depth attachment,
    # range pack, GPU readback, image paint and UI cursor as the street.
    page.evaluate("""() => {
      const street=testScene, rig=testRobot.clone(false), scene=street.clone(false)
      let box
      street.traverse(o=>{if(o.geometry?.type==='BoxGeometry')box=o.geometry})
      const geom=new box.constructor(1,1,1)
      const sample=street.getObjectByName('Chest inner liner')
      for(const [x,y,z,w,h] of [[0,-.6,-4.05,6,2.8],[-.57,.27,-2.05,.44,.4],[7.93,2.12,-8.55,.9,1]]) {
        const mesh=new sample.constructor(geom, sample.material)
        mesh.position.set(x,y,z);mesh.scale.set(w,h,.10);rig.add(mesh)
      }
      scene.add(rig)
      window.depthTargetScene=cam=>{
        rig.position.copy(cam.position);rig.quaternion.copy(cam.quaternion)
        return scene
      }
    }""")
    source.select_option("navigation")
    source.select_option("surface")
    ready()
    targets = []
    tan = math.tan(math.radians(32))
    for x, y, z in (
        (0.5, 0.5, 4),
        (0.37, 0.39, 2),
        (0.77, 0.76, 4),
        (0.5, 0.04, None),
        (0.92, 0.30, None),
    ):
        value, (u, v) = click_point(x, y)
        expected = (
            None
            if z is None
            else z
            * math.sqrt(
                1 + ((2 * u - 1) * 16 / 9 * tan) ** 2 + ((1 - 2 * v) * tan) ** 2
            )
        )
        if expected is None:
            assert value == "无回波", (x, y, value)
        else:
            assert abs(float(value.split()[0]) - expected) < 0.051, (
                value,
                expected,
                u,
                v,
            )
        targets.append(dict(expectedMetres=expected, displayed=value))
    canvas.press("Home")
    expect(reading).to_have_text("4.0 m")
    canvas.press("Shift+ArrowRight")
    assert page.locator(".depth-probe").evaluate("p=>parseFloat(p.style.left)>51")
    page.evaluate("delete window.depthTargetScene")
    seek(34)
    for on in (False, True):
        page.evaluate(
            "v=>engine.postMessage({type:'sensor',sensor:'depth',value:v})", on
        )
        if on:
            ready()
            assert source.input_value() == "surface"
        else:
            expect(page.locator(".depth-off")).to_have_text("深度相机关闭")
            stopped = page.evaluate("surfacePasses")
            seek(34.5)
            assert page.evaluate("surfacePasses") == stopped
    button("收起机器人视角").click()
    stopped = page.evaluate("surfacePasses")
    seek(35)
    assert page.evaluate("surfacePasses") == stopped
    button("展开机器人视角").click()
    ready()
    page.set_viewport_size(dict(width=720, height=480))
    panel, dock = (
        page.locator(s).bounding_box() for s in (".instrument", ".transport")
    )
    assert (
        panel["x"] + panel["width"] <= 720 and panel["y"] + panel["height"] <= dock["y"]
    )
    page.set_viewport_size(dict(width=1280, height=720))
    # Open a small recording with a full frame, an early sparse-only frame and
    # a legacy frame without depth. The player uses the original bytes first.
    f = page.evaluate("f")
    frames = [
        dict(f, timestamp=t, perception=dict(f["perception"])) for t in (0, 8, 16)
    ]
    frames[1]["perception"].pop("actors")
    frames[2]["perception"].pop("depth")
    button("记录").click()
    page.locator("input[type=file]").set_input_files(
        dict(
            name="walk.json",
            mimeType="application/json",
            buffer=json.dumps(dict(format="citywalk/1", frames=frames)).encode(),
        )
    )
    slider = page.get_by_label("回放位置")
    slider.wait_for()
    button("暂停").click()
    ready()
    assert source.input_value() == "navigation" and canvas.evaluate("c=>c.width") == 49
    source.select_option("surface")
    ready()
    assert source.locator("option:checked").inner_text() == "表面重建"
    slider.fill("8")
    slider.dispatch_event("pointerup")
    expect(source.locator("option[value=surface]")).to_have_js_property("disabled", True)
    assert source.input_value() == "navigation" and canvas.evaluate("c=>c.width") == 49
    slider.press("End")
    expect(page.locator(".depth-off")).to_have_text("本帧未记录深度")
    assert not errors, errors
    return dict(
        targets=targets,
        navigation=raw,
        headPoseMatches=True,
        pausedImageStable=True,
        earliestLegacySupported=True,
        compactLayout=[720, 480],
    )


def main():
    QA.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(QuietFiles, directory=ROOT / "dist")
    ) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}"
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(
                    channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"]
                )
                page = browser.new_page(viewport=dict(width=1280, height=720))
                result = check(page, url)
                browser.close()
        finally:
            server.shutdown()
    print(json.dumps(result, ensure_ascii=False), flush=True)
    (QA / "depth-v038.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf8"
    )


if __name__ == "__main__":
    main()
