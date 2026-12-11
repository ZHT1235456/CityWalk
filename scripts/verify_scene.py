"""Check the bundled UI using a development-only loopback origin and the real offline worker."""

import json
import gzip
import threading
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
QA = ROOT / ".cache/qa"


class QuietFiles(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def inspect_buildings(page):
    from io import BytesIO
    from PIL import ImageChops, ImageStat

    report = page.evaluate("inspectFacades()")
    assert report["removed"] > 500 and report["overlapPairs"] == 0, report
    wall = report.pop("wall")
    distances = {}
    for distance in (18, 65):
        eye = list(wall["focus"])
        eye[0] += wall["nx"] * distance
        eye[2] += wall["nz"] * distance
        camera = dict(**wall, eye=eye, shift=0)
        page.evaluate("(s) => window.facadeProbe=s", camera)
        page.wait_for_timeout(220)

        def crop():
            with Image.open(
                BytesIO(page.screenshot(clip=dict(x=695, y=362, width=160, height=146)))
            ) as im:
                return im.convert("RGB")

        first = crop()
        page.evaluate("window.facadeProbe.shift=.012")
        page.wait_for_timeout(220)
        delta = ImageChops.difference(first, crop()).convert("L")
        bright = sum(delta.histogram()[40:]) / (delta.width * delta.height)
        distances[distance] = dict(
            mean=round(ImageStat.Stat(delta).mean[0], 3), large=round(bright, 5)
        )
        assert bright < 0.16, (distance, distances)
    page.evaluate("window.facadeProbe=null")
    report["cameraShift12mm"] = distances
    return report


def inspect_errands(page, picture, oracle):
    results = {}

    def click(label):
        page.get_by_role("button", name=label, exact=True).click()

    def seek(value):
        page.evaluate("(v)=>engine.postMessage({type:'seek',value:v})", value)
        page.wait_for_function("(v)=>f.timestamp===v", arg=value, timeout=45000)
        page.wait_for_timeout(280)

    for kind, button in [("parcel", "去取快递"), ("groceries", "去买菜")]:
        oracle.command({"type": "reset"})
        oracle.dispatch(kind)
        times = {}
        while oracle.time < 120 and oracle.errand["phase"] != "completed":
            oracle.step()
            times.setdefault(oracle.errand["phase"], oracle.time)
        assert "completed" in times, (kind, times)
        start = times["collecting"]
        mid, leave, end = (
            round(start + 1.9, 1),
            round(times["returning"] + 0.2, 1),
            round(times["completed"] + 0.2, 1),
        )
        click("重置行走")
        page.wait_for_function("f.timestamp===0 && !f.errand && f.status==='paused'")
        click("临时任务")
        click(button)
        page.wait_for_function(
            "(k)=>f.errand?.kind===k && f.errand.phase==='outbound'", arg=kind
        )
        assert page.locator(".task-status").is_visible()
        assert page.evaluate(
            "f.timestamp===0 && f.status==='paused' && f.errand.remaining>5"
        )
        if kind == "groceries":
            click("临时任务")
            click("取消任务")
            page.wait_for_function("f.errand.phase==='cancelled' && f.timestamp===0")
            click("临时任务")
            click(button)
        seek(start)
        assert page.evaluate("f.errand.phase==='collecting'"), page.evaluate("f.errand")
        parked = page.evaluate("inspectCargo()")
        assert parked["visible"] and parked["dock"] < 0.002, parked
        seek(round(start + 1.4, 1))
        contact = page.evaluate("inspectCargo()")
        assert contact["gripToTray"] < 0.075, contact
        seek(mid)
        assert page.evaluate("f.errand.phase==='collecting' && f.errand.handoff>.6")
        if kind == "parcel":
            page.screenshot(path=str(picture))
            with Image.open(picture) as im:
                im.convert("RGB").save(ROOT / "docs/errand.webp", quality=88)
        seek(leave)
        assert page.evaluate("f.errand.phase==='returning'"), page.evaluate("f.errand")
        seek(end)
        assert page.evaluate("f.errand.phase==='completed' && f.timestamp>0")
        carried = page.evaluate("inspectCargo()")
        assert carried["visible"] and carried["hand"] < 0.002 and carried["dock"] > 2, (
            carried
        )
        results[kind] = dict(
            onCounter=parked, contact=contact, walking=carried, completedAtOrBefore=end
        )
    return results


def inspect_first_person(page):
    import math

    def seek(t):
        page.evaluate("(t)=>engine.postMessage({type:'seek',value:t})", t)
        page.wait_for_function("(t)=>f.timestamp===t", arg=t)

    def sample():
        page.wait_for_function("window.eyeSample()?.colors>12", timeout=30000)
        return page.evaluate("eyeSample()")

    before = sample()
    assert before["mount"] == "LINK_HEAD_YAW" and before["forward"] > 0.98, before
    assert (
        before["width"] >= 180
        and abs(before["width"] / before["height"] - 16 / 9) < 0.04
    ), before
    assert before["average"] > 20, before
    assert not any(
        t in page.locator("body").inner_text()
        for t in ("离线仿真", "林间步道", "© OpenStreetMap")
    )
    page.get_by_role("button", name="俯视", exact=True).click()
    page.wait_for_timeout(300)
    assert sample()["hash"] == before["hash"], (
        "Main camera changed the paused head view"
    )
    page.get_by_role("button", name="跟随", exact=True).click()
    seek(5.6)
    page.wait_for_function("(old)=>window.eyeSample()?.hash!==old", arg=before["hash"])
    page.wait_for_timeout(400)
    turning = sample()
    assert math.dist(before["position"], turning["position"]) > 0.7
    assert page.evaluate("f.status==='paused'")
    page.wait_for_timeout(260)
    assert sample()["hash"] == turning["hash"], "Paused view kept moving"
    page.get_by_role("button", name="深度图", exact=True).click()
    assert page.locator(".depth-view").is_visible()
    passes = page.evaluate("window.headPasses")
    seek(6.1)
    assert page.evaluate("window.headPasses") == passes, (
        "Hidden colour camera still drawing"
    )
    page.get_by_role("button", name="第一人称", exact=True).click()
    assert sample()["hash"] != turning["hash"]
    page.get_by_role("button", name="收起机器人视角").click()
    passes = page.evaluate("window.headPasses")
    seek(6.6)
    assert page.evaluate("window.headPasses") == passes
    page.get_by_role("button", name="展开机器人视角").click()
    sample()
    seek(8.4)
    page.wait_for_timeout(450)
    return {"atStart": before, "onTurn": turning}


def inspect_layout(page):
    page.set_viewport_size(dict(width=720, height=480))
    page.wait_for_timeout(320)
    boxes = page.evaluate("""() => {
        const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.x,r.y,r.right,r.bottom]}
        return Object.fromEntries(['.viewport','.head-actions','.identity','.view-tools','.transport','.instrument','.journey-card','.map-box']
          .map(s=>[s,rect(s)]))
    }""")
    assert boxes.pop(".viewport") == [0, 0, 720, 480], boxes
    for i, (a, r) in enumerate(boxes.items()):
        assert r[0] >= 0 and r[1] >= 0 and r[2] <= 720 and r[3] <= 480, (a, r)
        for b, t in list(boxes.items())[i + 1 :]:
            assert min(r[2], t[2]) <= max(r[0], t[0]) or min(r[3], t[3]) <= max(
                r[1], t[1]
            ), (a, b, r, t)
    page.get_by_role("button", name="临时任务", exact=True).click()
    assert page.get_by_role("button", name="去买菜", exact=True).is_visible()
    page.get_by_role("button", name="关闭面板").click()
    page.set_viewport_size(dict(width=1550, height=870))


def run():
    QA.mkdir(parents=True, exist_ok=True)
    handler = partial(QuietFiles, directory=str(ROOT / "dist"))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    listener = threading.Thread(target=server.serve_forever, daemon=True)
    listener.start()
    try:
        with sync_playwright() as pw, TemporaryDirectory() as tmp:
            browser = pw.chromium.launch(
                channel="msedge",
                headless=True,
                args=["--enable-webgl", "--ignore-gpu-blocklist"],
            )
            page = browser.new_page(
                viewport={"width": 1550, "height": 870}, device_scale_factor=1
            )
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "console",
                lambda m: errors.append(m.text[:450]) if m.type == "error" else None,
            )
            page.add_init_script(path=str(ROOT / "scripts/inspect-shell.js"))
            page.add_init_script("""const Base=Worker; window.Worker=class extends Base {
                constructor(...a){super(...a); this.addEventListener('message',({data})=>{
                  if(data.type==='frame')window.f=data.data; if(data.type==='error')window.failed=data.message});
                  window.engine=this}
                postMessage(data,...r){if(data.type==='init')window.solids=data.solids;super.postMessage(data,...r)}};""")
            page.goto(f"http://127.0.0.1:{server.server_port}")
            page.wait_for_function(
                "window.f || window.failed || document.querySelector('#startup[data-error]')",
                timeout=90000,
            )
            if page.locator("#startup[data-error]").count():
                raise AssertionError(
                    (page.locator("#startup-status").inner_text(), errors)
                )
            assert not page.evaluate("window.failed"), page.evaluate("window.failed")
            assert page.locator(".viewport").bounding_box()["height"] > 630
            solids = page.evaluate("window.solids")
            (QA / "journey-solids.json").write_text(
                json.dumps(solids), encoding="utf-8"
            )
            page.evaluate(
                "engine.postMessage({type:'pause'});engine.postMessage({type:'seek',value:8.4})"
            )
            page.wait_for_function("f.timestamp===8.4")
            page.wait_for_timeout(450)
            print(
                "Rendered solids",
                len(solids),
                "local action",
                page.evaluate("f.navigation.selected"),
                flush=True,
            )
            sys.path.insert(0, str(ROOT))
            from backend.engine import Engine

            def read(relative):
                return json.loads((ROOT / relative).read_bytes())

            oracle = Engine(
                dict(
                    dem=read("public/assets/city/district.json")["dem"],
                    circuit=read("public/assets/city/circuit.json"),
                    solids=solids,
                ),
                read("public/assets/walker.json"),
            )
            oracle.command({"type": "seek", "value": 8.4})
            check = page.evaluate(
                "({selected:f.navigation.selected,pose:f.robot.jointStates,risk:f.perception.depth.risk})"
            )
            assert (
                check["selected"] == oracle.selected
                and abs(check["risk"] - oracle.risks[1]) < 0.0002
            )
            assert all(
                abs(value - oracle.pose["jointStates"][key]) < 0.00025
                for key, value in check["pose"].items()
            )
            image = Path(tmp) / "view.png"
            page.screenshot(path=str(image))
            with Image.open(image) as src:
                src.convert("RGB").save(ROOT / "docs/citywalk.webp", quality=88)
            page.wait_for_function("!!window.testChest")
            assert (
                page.get_by_role("button", name="街区", exact=True).get_attribute(
                    "aria-pressed"
                )
                == "true"
            )
            page.get_by_role("button", name="跟随", exact=True).click()
            buildings = inspect_buildings(page)
            print("Building geometry and small camera movements", buildings, flush=True)
            eyes = inspect_first_person(page)
            (QA / "head-view-metrics.json").write_text(json.dumps(eyes, indent=2))
            print(
                "Head-mounted colour view, depth switch, pause and orbit",
                eyes,
                flush=True,
            )
            inspection = page.evaluate("inspectChest()")
            assert inspection["openEdges"] == 0 and inspection["cover"] == [81] * 4, (
                inspection
            )
            assert (
                inspection["nativeLinks"] == 25
                and inspection["nativeTriangles"] == 186957
            ), inspection
            assert inspection["before"][0] < inspection["covered"], inspection
            print("Chest geometry", inspection, flush=True)
            page.evaluate("window.testView='front'")
            page.wait_for_timeout(220)

            def shot():
                area = page.locator(".viewport").bounding_box()
                return page.screenshot(
                    clip={
                        "x": round(area["x"] + area["width"] / 2 - 265),
                        "y": round(area["y"] + area["height"] / 2 - 260),
                        "width": 530,
                        "height": 520,
                    }
                )

            from io import BytesIO

            with Image.open(BytesIO(shot())) as front:
                front.convert("RGB").save(ROOT / "docs/chest.webp", quality=91)
            page.evaluate("window.testView='turn'")
            shots = []
            visible_poses = []
            sole_clearances = []
            for tick in range(232, 268):
                at = tick / 10
                page.evaluate("(t)=>engine.postMessage({type:'seek',value:t})", at)
                page.wait_for_function("(t)=>f.timestamp===t", arg=at)
                page.wait_for_timeout(120)
                pose = page.evaluate("inspectPose()")
                assert pose["maxReach"] <= 0.64 and pose["maxHeight"] <= 1.60, pose
                assert 0.154 < pose["shoeRadius"] <= 0.160, pose
                visible_poses.append(pose)
                for e, n, height in pose["bottoms"].values():
                    sole_clearances.append(height - oracle.world.ground(e, n) - 0.057)
                with Image.open(BytesIO(shot())) as frame:
                    shots.append(frame.convert("RGB"))
            visual_metrics = dict(
                chest=inspection,
                buildings=buildings,
                maxReach=max(p["maxReach"] for p in visible_poses),
                maxHeight=max(p["maxHeight"] for p in visible_poses),
                shoeRadius=max(p["shoeRadius"] for p in visible_poses),
                minSole=min(sole_clearances),
            )
            print("Rendered gait", visual_metrics, flush=True)
            assert visual_metrics["minSole"] >= 0.0, visual_metrics
            (QA / "visual-metrics.json").write_text(
                json.dumps(visual_metrics, indent=2)
            )
            shots[0].save(
                ROOT / "docs/gait.webp",
                save_all=True,
                append_images=shots[1:],
                duration=100,
                loop=0,
                quality=83,
                method=4,
            )
            page.evaluate("window.testView=null")
            page.get_by_role("button", name="图层", exact=True).click()
            switch = page.get_by_label("深度相机", exact=True)
            switch.click()
            page.wait_for_function(
                "!f.sensors.depth && f.perception.depth.bytes.length===0"
            )
            switch.click()
            page.wait_for_function(
                "f.sensors.depth && f.perception.depth.bytes.length>0"
            )
            page.get_by_role("button", name="关闭面板").click()
            tasks = inspect_errands(page, image, oracle)
            print("Errand pickup and carrying", tasks, flush=True)
            inspect_layout(page)
            (QA / "errand-metrics.json").write_text(json.dumps(tasks, indent=2))
            page.get_by_role("button", name="路线总览").click()
            page.get_by_role("button", name="俯视", exact=True).click()
            page.wait_for_timeout(500)
            page.screenshot(path=str(QA / "journey-map.png"))
            page.get_by_role("button", name="跟随", exact=True).click()
            page.get_by_role("button", name="记录", exact=True).click()
            page.get_by_role("button", name="回放最近记录").click()
            page.wait_for_function("!!document.querySelector('[aria-label=回放位置]')")
            page.get_by_role("button", name="记录", exact=True).click()
            page.get_by_role("button", name="返回实时行走").click()
            page.wait_for_function("!document.querySelector('[aria-label=回放位置]')")
            page.get_by_role("button", name="记录", exact=True).click()
            with page.expect_download() as downloaded:
                page.get_by_role("button", name="导出记录").click()
            clip = Path(tmp) / "walk.json.gz"
            downloaded.value.save_as(clip)
            saved = json.loads(gzip.decompress(clip.read_bytes()))
            assert {
                f["errand"]["phase"] for f in saved["frames"] if f.get("errand")
            } >= {"outbound", "collecting", "returning", "completed"}
            page.locator("input[type=file]").set_input_files(str(clip))
            page.wait_for_function("!!document.querySelector('[aria-label=回放位置]')")
            page.get_by_role("button", name="记录", exact=True).click()
            page.get_by_role("button", name="返回实时行走").click()
            for frame in saved["frames"]:
                frame.pop("errand", None)
                for fixture in frame["fixtures"]:
                    fixture.pop("side", None)
            legacy = Path(tmp) / "legacy.json.gz"
            legacy.write_bytes(gzip.compress(json.dumps(saved).encode()))
            page.get_by_role("button", name="记录", exact=True).click()
            page.locator("input[type=file]").set_input_files(str(legacy))
            page.wait_for_function("!!document.querySelector('[aria-label=回放位置]')")
            page.wait_for_function("window.eyeSample()?.colors>12")
            assert page.locator(".task-status").count() == 0
            page.get_by_role("button", name="记录", exact=True).click()
            page.get_by_role("button", name="返回实时行走").click()
            page.get_by_role("button", name="地图来源与许可").click()
            page.get_by_text("来源与许可全文", exact=True).click()
            assert (
                page.frame_locator("iframe")
                .get_by_role("heading", name="资源来源与许可")
                .is_visible()
            )
            assert not errors, errors
            print(
                "Depth toggle, replay, desktop layout, camera controls and notices passed.",
                flush=True,
            )
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
