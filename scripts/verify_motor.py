"""Exercise the three street errands, automatic recovery, persisted poses and packaged physics."""

import json
import re
import base64
import threading
import gzip
import tempfile
import time
import subprocess
from pathlib import Path
from functools import partial
from http.server import ThreadingHTTPServer

from playwright.sync_api import expect, sync_playwright
from verify_scene import ROOT, QA, QuietFiles


def open_physics_worker(page):
    return page.evaluate("""() => {
        const worker=new Worker('/motor-worker.js',{type:'module'})
        window.closeMotorTrialWorker=()=>worker.terminate()
        window.motorRequest=msg=>new Promise((resolve,reject)=>{
            worker.onerror=e=>reject(Error(e.message))
            worker.onmessage=({data})=>{
                if(data.type==='error') {reject(Error(data.message)); return}
                const {samples,events,support,catalog,joints,...outcome}=data
                resolve(outcome)
            }
            worker.postMessage(msg)
        })
        return motorRequest({type:'init'})
    }""")


def check_packaged_results(page):
    frozen = json.loads((ROOT / "training/evaluation.json").read_bytes())
    info = open_physics_worker(page)
    assert info["revision"] == frozen["version"]
    expected = {
        k: [s["passed"] for s in v["tests"]] for k, v in frozen["tasks"].items()
    }
    try:
        outcomes = page.evaluate(
            """async cases => {
            const results={}
            for(const [task,count] of Object.entries(cases)) {
                results[task]=[]
                for(let index=0; index<count; index++)
                    results[task].push((await motorRequest({type:'test', task, index})).success)
            }
            return results
        }""",
            {k: len(v) for k, v in expected.items()},
        )
        assert outcomes == expected
        return {k: sum(v) for k, v in outcomes.items()}
    finally:
        page.evaluate("window.closeMotorTrialWorker()")


def check_recovery(page):
    open_physics_worker(page)
    try:
        return page.evaluate("""async () => {
            const out={}
            const cfg=await (await fetch('/assets/motor/policies.json')).json()
            const unsafe=await motorRequest({type:'perform',task:'front',condition:cfg.tasks.supine.test[0]})
            if(!unsafe.declined || unsafe.parts.length || unsafe.passed)throw Error('Unsafe launch was accepted')
            for(const [site,angle,power] of [['torso',0,45],['shoulder',1.55,54],['pelvis',3.14,34]]){
                const c=cfg.tasks.front.test[0]
                const joints=Object.fromEntries(cfg.joints.map((k,i)=>[k,c.state[i+8]]))
                const collision={azimuth:angle,impulse:power,site,twice:site==='shoulder',height:c.state[3],
                    orientation:c.state.slice(4,8),joints,jointRates:{},velocity:[0,0,0],angular:[0,0,0]}
                const r=await motorRequest({type:'collision',collision,requestId:1})
                if(r.parts.length<2) throw Error('Missing impact response')
                for(let i=1;i<r.parts.length;i++){
                    const a=r.parts[i-1].samples.slice(-31),b=r.parts[i].samples
                    if(!a.every((v,k)=>Math.abs(v-b[k])<1e-6))throw Error('Discontinuous recovery pose')
                }
                out[site]={stood:r.settled,phases:r.phases,seconds:r.stableAt}
            }
            return out
        }""")
    finally:
        page.evaluate("window.closeMotorTrialWorker()")


def check_reflex_subset(page):
    from verify_reflexes import run_batch

    cases = json.loads((QA / "reflex-heldout.json").read_bytes())
    report = json.loads((ROOT / "training/reflex_evaluation.json").read_bytes())
    assert open_physics_worker(page)["reflexRevision"] == report["revision"]
    page.evaluate("window.closeMotorTrialWorker()")
    jobs = []
    expected = []
    for task in ("front", "side", "back"):
        for i in range(0, 96, 8):
            jobs.append(
                dict(
                    type="flip_check",
                    mode="bank",
                    task=task,
                    condition=cases["flips"][task][i],
                )
            )
            expected.append(report["flips"][task]["tests"][i]["bank"]["pick"] >= 0)
    for i in range(0, 96, 8):
        jobs.append(
            dict(type="impact_check", mode="bank", condition=cases["impacts"][i])
        )
        expected.append(report["impact"]["bank"]["tests"][i]["response"]["settled"])
    output = run_batch(page, jobs, 2)
    assert [r["pick"] >= 0 if "pick" in r else r["settled"] for r in output] == expected
    return len(output)


def capture_action(page, status):
    client = page.context.new_cdp_session(page)
    packets = []
    try:
        w, h = page.evaluate("()=>[innerWidth,innerHeight]")
        clip = dict(x=0, y=0, width=w, height=h, scale=min(1, 1040 / w))
        deadline = time.monotonic() + 65
        while time.monotonic() < deadline:
            stamp = time.monotonic()
            data = client.send(
                "Page.captureScreenshot", dict(format="jpeg", quality=88, clip=clip)
            )
            packets.append((stamp, data["data"]))
            if any(
                term in status.inner_text()
                for term in ("已落地站稳", "已恢复站立", "未能站稳")
            ):
                break
            page.wait_for_timeout(40)
    finally:
        client.detach()
    assert len(packets) >= 14, len(packets)
    durations = [
        min(350, max(50, round((b[0] - a[0]) * 1000)))
        for a, b in zip(packets, packets[1:])
    ] + [500]
    return [v for _, v in packets], durations


def trigger_street_impact(page, command):
    for worker in page.workers:
        if worker.url.split("?")[0].endswith("/simulation-worker.js"):
            worker.evaluate(
                "cmd=>self.dispatchEvent(new MessageEvent('message',{data:cmd}))",
                command,
            )
            return
    page.evaluate("cmd=>window.streetWorker.postMessage(cmd)", command)


def inspect(page, capture=False, verify_all=False):
    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def menu():
        button("临时任务").click()
        return page.get_by_role("region", name="临时任务")

    panel = menu()
    names = [
        s.strip() for s in panel.get_by_role("button").all_text_contents() if s.strip()
    ]
    assert names == ["去取快递", "去买菜", "前空翻", "侧空翻", "后空翻"], names
    assert not button("动作训练").count()
    panel.get_by_label("关闭面板").click()
    if button("暂停").count():
        button("暂停").click()
    menu().get_by_role("button", name="前空翻", exact=True).click()
    status = page.locator(".task-status")
    expect(status).to_contain_text("等待继续")
    menu().get_by_role("button", name="取消任务", exact=True).click()
    expect(status).to_have_count(0)
    # Start all three from the actual city HUD; global pause and speed also apply during flight.
    button("继续").click()
    status_by_task = {}
    samples = []
    durations = []
    for kind in ("前空翻", "侧空翻", "后空翻"):
        page.get_by_label("播放倍率").select_option("0.5" if capture else "1")
        menu().get_by_role("button", name=kind, exact=True).click()
        expect(status).to_contain_text(kind, timeout=8000)
        expect(status).to_contain_text("执行中", timeout=75000)
        if kind == "前空翻" and not capture:
            button("暂停").click()
            expect(button("继续")).to_be_visible()
            before = page.locator(".metric").nth(1).inner_text()
            page.wait_for_timeout(280)
            assert page.locator(".metric").nth(1).inner_text() == before
            button("继续").click()
        if capture:
            samples_now, durations_now = capture_action(page, status)
            samples.extend(samples_now)
            durations.extend(durations_now)
        expect(status).to_contain_text("已落地站稳", timeout=120000)
        status_by_task[kind] = status.inner_text()
        assert "未能站稳" not in status_by_task[kind], status_by_task
    page.get_by_label("播放倍率").select_option("1")
    if capture:
        import imageio_ffmpeg

        page.get_by_label("播放倍率").select_option("0.5")
        trigger_street_impact(
            page,
            dict(type="impact", azimuth=1.2, impulse=54, site="shoulder", twice=True),
        )
        expect(status).to_contain_text(
            re.compile("正在稳住身体|正在自行起身"), timeout=150000
        )
        images, elapsed = capture_action(page, status)
        samples.extend(images)
        durations.extend(elapsed)
        expect(status).to_contain_text("已恢复站立", timeout=150000)
        status_by_task["肩部连续受撞"] = status.inner_text()
        page.get_by_label("播放倍率").select_option("1")

        path = ROOT / "docs/街区动作实录.mp4"
        with tempfile.TemporaryDirectory(dir=QA) as tmp:
            target = Path(tmp) / "street.mp4"
            with subprocess.Popen(
                [
                    imageio_ffmpeg.get_ffmpeg_exe(),
                    "-loglevel",
                    "error",
                    "-f",
                    "image2pipe",
                    "-framerate",
                    "24",
                    "-vcodec",
                    "mjpeg",
                    "-i",
                    "pipe:0",
                    "-vf",
                    "scale=960:-2",
                    "-an",
                    "-c:v",
                    "libx264",
                    "-crf",
                    "24",
                    "-preset",
                    "veryfast",
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                    str(target),
                ],
                stdin=subprocess.PIPE,
            ) as writer:
                clock = 0
                written = 0
                for encoded, ms in zip(samples, durations):
                    clock += ms * 24 / 1000
                    frame = base64.b64decode(encoded)
                    for _ in range(round(clock) - written):
                        writer.stdin.write(frame)
                    written = round(clock)
                writer.stdin.close()
                if writer.wait() != 0:
                    raise RuntimeError("街区实录编码失败")
            target.replace(path)
        status_by_task["filmFrames"] = len(samples)
    if verify_all:
        status_by_task["heldOut"] = check_packaged_results(page)
        status_by_task["reflexChecks"] = check_reflex_subset(page)
    return status_by_task


def main():
    QA.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(QuietFiles, directory=ROOT / "dist")
    ) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(
                    channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"]
                )
                page = browser.new_page(viewport=dict(width=1040, height=660))
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on(
                    "console",
                    lambda m: errors.append(m.text) if m.type == "error" else None,
                )
                page.add_init_script("""const BuiltIn=Worker;window.seen=[];
                    window.Worker=class extends BuiltIn{ constructor(...args){super(...args);
                    if(String(args[0]).includes('simulation-worker'))window.streetWorker=this;
                    this.addEventListener('message',({data})=>{if(data.type==='frame'){
                      const f=data.data; window.lastFrame=f;
                      if(f.maneuver && f.robot.quaternion) window.seen.push([f.maneuver.kind,f.maneuver.phase,f.robot.quaternion,f.navigation.distance])}})}}""")
                page.goto(f"http://127.0.0.1:{server.server_port}/")
                expect(
                    page.get_by_role("button", name="暂停", exact=True)
                ).to_be_visible(timeout=120000)
                try:
                    result = inspect(page)
                except Exception:
                    print(page.locator("body").inner_text()[-1900:], errors, flush=True)
                    raise
                for key in ("front", "side", "back"):
                    rotations = page.evaluate(
                        "key=>seen.filter(s=>s[0]===key).map(s=>1-2*(s[2][1]**2+s[2][2]**2))",
                        key,
                    )
                    assert min(rotations) < -0.65, (key, rotations)
                # Check the round-trip through the user's normal record controls.
                page.get_by_role("button", name="记录", exact=True).click()
                with page.expect_download() as download:
                    page.get_by_role("button", name="导出记录", exact=True).click()
                with tempfile.TemporaryDirectory() as tmp:
                    path = Path(tmp) / "街区动作.json.gz"
                    download.value.save_as(path)
                    recorded = json.loads(gzip.decompress(path.read_bytes()))["frames"]
                    for key in ("front", "side", "back"):
                        motion = [
                            f
                            for f in recorded
                            if (f.get("maneuver") or {}).get("kind") == key
                            and "quaternion" in f["robot"]
                        ]
                        assert len(motion) > 12 and any(
                            "midPose" in f["robot"] for f in motion
                        ), (
                            key,
                            len(motion),
                            recorded[0]["timestamp"],
                            recorded[-1]["timestamp"],
                        )
                    page.locator("input[type=file]").set_input_files(path)
                    expect(page.get_by_label("回放位置")).to_be_visible()
                page.get_by_role("button", name="临时任务", exact=True).click()
                expect(
                    page.get_by_role("button", name="前空翻", exact=True)
                ).to_be_disabled()
                page.get_by_label("关闭面板").click()
                page.get_by_role("button", name="记录", exact=True).click()
                page.get_by_role("button", name="返回实时行走", exact=True).click()
                page.get_by_label("播放倍率").select_option("2")
                page.evaluate(
                    """streetWorker.postMessage({type:'impact',azimuth:.75,impulse:24,site:'torso',twice:false})"""
                )
                status = page.locator(".task-status").filter(has_text="受到碰撞")
                expect(status).to_be_visible(timeout=12000)
                expect(status).to_contain_text("已恢复站立", timeout=150000)
                page.get_by_label("播放倍率").select_option("1")
                page.get_by_role("button", name="暂停", exact=True).click()
                result["recovery"] = check_recovery(page)
                page.set_viewport_size(dict(width=720, height=480))
                page.get_by_role("button", name="临时任务", exact=True).click()
                panel = page.get_by_role("region", name="临时任务")
                assert panel.get_by_role(
                    "button", name="后空翻", exact=True
                ).is_visible()
                bounds = panel.bounding_box()
                assert (
                    bounds["x"] >= 0
                    and bounds["y"] >= 0
                    and bounds["x"] + bounds["width"] <= 721
                )
                assert not errors, errors
                print(json.dumps(result, ensure_ascii=False), flush=True)
                browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
