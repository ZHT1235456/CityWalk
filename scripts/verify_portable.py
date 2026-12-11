"""Exercise the shipped Windows executable in isolation on a fresh connected profile and again with external networking blocked."""

import argparse
import base64
from io import BytesIO
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request
import psutil
from PIL import Image
from playwright.sync_api import Error as PlaywrightError, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
URL = "http://127.0.0.1"


def capture_walk(page):
    # Capture the live EXE. Keep the street crop at native buffer resolution
    # so rescaling the preview cannot hide fine window and roof edges.
    samples = page.evaluate("""async () => {
        const eye = document.querySelector('.eye-view')
        const street = document.querySelector('canvas[aria-label="连续步行环境"]')
        const crop = document.createElement('canvas')
        crop.width = Math.min(824, Math.floor(street.width*.58))
        crop.height = Math.min(Math.round(crop.width*9/16), Math.floor(street.height*.56))
        const ctx = crop.getContext('2d', {alpha:false})
        const x = Math.floor(street.width*.06), y = Math.floor(street.height*.07)
        const frames = []
        for (let i=0; i<34; i++) {
            await new Promise(done => requestAnimationFrame(() => {
                ctx.drawImage(street,x,y,crop.width,crop.height,0,0,crop.width,crop.height)
                frames.push([performance.now(), ...[eye,crop].map(c=>c.toDataURL('image/png').split(',')[1])])
                done()
            }))
            await new Promise(r => setTimeout(r,100))
        }
        return frames
    }""")
    delay = [max(30, round(b[0] - a[0])) for a, b in zip(samples, samples[1:])]
    for index, name in enumerate(("first-person", "buildings"), start=1):
        assert len({sample[index] for sample in samples}) > 12, name
        frames = []
        for sample in samples:
            with Image.open(BytesIO(base64.b64decode(sample[index]))) as im:
                frames.append(im.convert("RGB"))
        assert min(hi - lo for lo, hi in frames[0].getextrema()) > 60, name
        frames[0].save(
            ROOT / f"docs/{name}.webp",
            save_all=True,
            append_images=frames[1:],
            duration=delay + [delay[-1]],
            loop=0,
            quality=89,
            method=4,
        )


def capture_shop_walk(page, wait_js):
    page.get_by_label("播放倍率").select_option("8")
    wait_js("parseFloat(document.querySelector('.metric b').textContent)>=.074", 90)
    page.get_by_label("播放倍率").select_option("1")
    session = page.context.new_cdp_session(page)
    packets = []

    def frame(event):
        stamp = event["metadata"]["timestamp"]
        if not packets or stamp - packets[-1][0] >= 0.074:
            packets.append((stamp, event["data"]))
        session.send("Page.screencastFrameAck", {"sessionId": event["sessionId"]})

    session.on("Page.screencastFrame", frame)
    try:
        session.send(
            "Page.startScreencast",
            dict(
                format="jpeg", quality=85, maxWidth=1080, maxHeight=685, everyNthFrame=1
            ),
        )
        end = time.monotonic() + 9
        while time.monotonic() < end and (
            len(packets) < 32 or packets[-1][0] - packets[0][0] < 3
        ):
            page.wait_for_timeout(100)
    finally:
        session.send("Page.stopScreencast")
        session.detach()
    assert len(packets) >= 20, "WebView2 yielded too few live compositor frames"
    frames = [
        Image.open(BytesIO(base64.b64decode(data))).convert("RGB")
        for _, data in packets
    ]
    delays = [
        max(20, round(1000 * (b[0] - a[0]))) for a, b in zip(packets, packets[1:])
    ]
    assert sum(delays) / len(delays) < 160 and max(delays) < 550, delays
    frames[0].save(
        ROOT / "docs/街区步行实录.webp",
        save_all=True,
        append_images=frames[1:],
        duration=delays + [delays[-1]],
        loop=0,
        quality=85,
        method=4,
    )
    print(
        f"Native street film: {len(frames)} frames, {sum(delays) / 1000:.2f}s",
        flush=True,
    )


def inspect_depth(page, wait_js):
    page.get_by_role("button", name="深度图", exact=True).click()
    painted = """(() => {
      const v=document.querySelector('.depth-reading output')?.textContent
      return !!v && v !== '—'
    })()"""
    wait_js(painted, 20)
    canvas = page.locator(".depth-view")
    source = page.get_by_label("深度来源")
    assert source.input_value() == "surface"
    assert canvas.evaluate("c=>[c.width,c.height]") == [384, 216]
    # Read the visible 2D image at reduced size. Count distinct updates as
    # well as display refreshes without forcing synchronous WebGL readback.
    stats = canvas.evaluate("""canvas => new Promise(done => {
      const c=document.createElement('canvas');c.width=40;c.height=24
      const ctx=c.getContext('2d',{willReadFrequently:true}), hashes=new Set(), colors=new Set()
      let began,frames=0
      function sample(now){
        began??=now;frames++;ctx.drawImage(canvas,0,0,40,24)
        const p=ctx.getImageData(0,0,40,24).data
        let hash=5381
        for(let i=0;i<p.length;i+=4){
          const rgb=(p[i]<<16)|(p[i+1]<<8)|p[i+2]
          hash=(Math.imul(hash,33)^rgb)>>>0;colors.add(rgb)
        }
        hashes.add(hash)
        if(now-began>=2400)done({updates:hashes.size,colors:colors.size,
          seconds:(now-began)/1000,displayHz:Math.round((frames-1)*1000/(now-began))})
        else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })""")
    assert stats["colors"] > 60 and stats["updates"] > 2, stats
    source.select_option("navigation")
    wait_js(painted, 10)
    assert canvas.evaluate("c=>[c.width,c.height]") == [49, 9]
    canvas.press("Home")
    assert page.get_by_label("测点距离").inner_text() != "—"
    page.get_by_role("button", name="第一人称", exact=True).click()
    return stats


def capture_depth_pair(page, wait_js):
    """Read both views from the shipped EXE, while paused at the same head pose."""
    from PIL import ImageDraw, ImageFont

    def button(text):
        return page.get_by_role("button", name=text, exact=True)

    button("重置行走").click()
    button("继续").wait_for()
    page.get_by_label("播放倍率").select_option("8")
    button("继续").click()
    clock = "document.querySelectorAll('.metric b')[1].textContent"
    wait_js(f"{clock} >= '00:28'", 65)
    page.get_by_label("播放倍率").select_option("1")
    wait_js(f"{clock} >= '00:33'", 15)
    button("暂停").click()
    button("继续").wait_for()
    page.wait_for_timeout(400)
    stamp = page.evaluate(clock)

    def bitmap(selector):
        encoded = page.locator(selector).evaluate(
            "c=>c.toDataURL('image/png').split(',')[1]"
        )
        return Image.open(BytesIO(base64.b64decode(encoded))).convert("RGB")

    rgb = bitmap(".eye-view")
    button("深度图").click()
    wait_js(
        "!!document.querySelector('.depth-reading output') && document.querySelector('.depth-reading output').textContent!=='—'",
        10,
    )
    depth = bitmap(".depth-view")
    assert depth.size == (384, 216) and page.evaluate(clock) == stamp
    # Choose a returned surface in the upper part of the frame, above the road.
    data = depth.load()
    candidates = []
    for y in range(46, 108, 6):
        start = None
        for x in range(8, depth.width - 8):
            r, g, b = data[x, y]
            if r > 225 and g > 110 and g > b and r > g:
                if start is None:
                    start = x
            elif start is not None:
                candidates.append((x - start, (start + x) // 2, y))
                start = None
    _, x, y = max(candidates, default=(0, 192, 140))
    box = page.locator(".depth-view").bounding_box()
    page.mouse.click(
        box["x"] + box["width"] * (x + 0.5) / 384,
        box["y"] + box["height"] * (y + 0.5) / 216,
    )
    reading = page.get_by_label("测点距离").inner_text()
    assert reading.endswith(" m")
    u, v = page.locator(".depth-probe").evaluate(
        "p=>[parseFloat(p.style.left)/100,parseFloat(p.style.top)/100]"
    )
    # Reuse the application's actual calibrated legend. Labels in the margins
    # identify the two synchronized images without obscuring either surface.
    key = Image.open(BytesIO(page.locator(".depth-key").screenshot())).convert("RGB")
    w, h = 384, 216
    sheet = Image.new("RGB", (2 * w + 3, h + 67), "#14202f")
    rgb = rgb.resize((w, h), Image.Resampling.LANCZOS)
    sheet.paste(rgb, (0, 28))
    sheet.paste(depth, (w + 3, 28))
    sheet.paste(key.resize((w, 33), Image.Resampling.LANCZOS), (w + 3, h + 29))
    draw = ImageDraw.Draw(sheet)
    fonts = Path(os.environ["SystemRoot"]) / "Fonts"
    label = ImageFont.truetype(str(fonts / "msyh.ttc"), 15)
    num = ImageFont.truetype(str(fonts / "consola.ttf"), 16)
    draw.text((9, 4), "第一人称", font=label, fill="#e3ebed")
    draw.text((w + 12, 4), "表面测距", font=label, fill="#e3ebed")
    draw.text((sheet.width - 9, 5), reading, font=num, fill="#f8f3e7", anchor="rt")
    draw.text((10, h + 34), stamp, font=num, fill="#bac8d5")
    for offset in (0, w + 3):
        cx, cy = round(w * u) + offset, round(h * v) + 28
        draw.ellipse((cx - 5, cy - 5, cx + 5, cy + 5), outline="#13202e", width=2)
        draw.ellipse((cx - 4, cy - 4, cx + 4, cy + 4), outline="#fff5df", width=1)
    sheet.save(ROOT / "docs/深度测距对照.webp", lossless=True, method=5)
    return dict(timestamp=stamp, reading=reading)


def launch(executable, root, label, offline, capture):
    with socket.socket() as portfinder:
        portfinder.bind(("127.0.0.1", 0))
        port = portfinder.getsockname()[1]
    session = root / "web-profile"
    local = root / "user-cache"
    local.mkdir(exist_ok=True)
    system = Path(os.environ["SystemRoot"])
    env = os.environ.copy()
    for name in (
        "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "PYTHONHOME",
        "PYTHONPATH",
        "NODE_PATH",
        "VIRTUAL_ENV",
    ):
        env.pop(name, None)
    env.update(
        PATH=str(system / "System32") + ";" + str(system),
        LOCALAPPDATA=str(local),
        WEBVIEW2_USER_DATA_FOLDER=str(session),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f"--remote-debugging-port={port} --disable-background-networking --disable-component-update",
    )
    if offline:
        env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] += (
            ' --proxy-server=127.0.0.1:9 "--proxy-bypass-list=localhost;*.localhost;127.0.0.1"'
            ' --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost"'
        )
    start = time.monotonic()
    process = subprocess.Popen([str(executable)], cwd=executable.parent, env=env)
    children = []
    try:
        deadline = time.monotonic() + 220
        address = f"{URL}:{port}"
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(
                    f"Application exited before the renderer started: {process.returncode}"
                )
            try:
                with urllib.request.urlopen(
                    address + "/json/list", timeout=0.6
                ) as response:
                    if any(
                        "tauri.localhost" in t.get("url", "")
                        for t in json.load(response)
                    ):
                        break
            except OSError:
                pass
            time.sleep(0.2)
        else:
            raise RuntimeError("Renderer did not start within 220 s")
        with sync_playwright() as pw:
            browser = pw.chromium.connect_over_cdp(address, timeout=20000)
            page = next(
                p
                for c in browser.contexts
                for p in c.pages
                if "tauri.localhost" in p.url
            )
            if not offline and capture == "motor":
                page.evaluate("""() => {
                    const Native=window.Worker
                    window.Worker=class extends Native {
                        constructor(...args){
                            super(...args)
                            if(String(args[0]).includes("simulation-worker")) window.streetWorker=this
                        }
                    }
                }""")
            page.evaluate("""() => {
              window.bootMessages = []
              const sample = () => {
                const splash = document.getElementById('startup')
                const stage = splash && !splash.hasAttribute('data-ready')
                  ? document.getElementById('startup-status').textContent : '街景已显示'
                if(bootMessages.at(-1)!==stage) bootMessages.push(stage)
                if(!splash) observer.disconnect()
              }
              const observer = new MutationObserver(sample)
              observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-ready']})
              sample()
            }""")

            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "console",
                lambda m: errors.append(m.text[:280]) if m.type == "error" else None,
            )

            def wait_js(expression, timeout):
                end = time.monotonic() + timeout
                while time.monotonic() < end:
                    if page.evaluate(expression):
                        return
                    time.sleep(0.20)
                raise RuntimeError(str((page.locator("body").inner_text(), errors)))

            wait_js(
                "!!document.querySelector('.primary:enabled') && !!document.querySelector('.eye-view')",
                150,
            )
            wait_js(
                "parseFloat(document.querySelector('.metric b').textContent) >= .001",
                30,
            )
            wait_js(
                """(()=>{const eye=document.querySelector('.eye-view');if(!eye)return false;
                const c=document.createElement('canvas');c.width=32;c.height=18;const ctx=c.getContext('2d');
                ctx.drawImage(eye,0,0,32,18);const data=ctx.getImageData(0,0,32,18).data;
                return new Set(Array.from(data).filter((v,i)=>i%4===1)).size>22})()""",
                30,
            )
            assert all(
                t not in page.locator("body").inner_text()
                for t in ("离线仿真", "林间步道", "© OpenStreetMap")
            )
            assert all(
                page.get_by_role("button", name=label, exact=True).get_attribute(
                    "aria-pressed"
                )
                == "true"
                for label in ("街区", "暮色")
            )
            ready = round(time.monotonic() - start, 1)
            depth_stats = inspect_depth(page, wait_js)
            bundle = re.search(
                r'src="(/assets/index-[^"]+\.js)"',
                (ROOT / "dist/index.html").read_text(encoding="utf8"),
            ).group(1)
            assert bundle in page.evaluate(
                "Array.from(document.scripts,s=>s.src && new URL(s.src).pathname)"
            )
            assert page.evaluate("""performance.getEntriesByType('resource').some(
                r => new URL(r.name).pathname === '/assets/robots/pm01-edu.glb')""")
            assert page.evaluate("""async () => {
                const terms = await (await fetch('/licenses.html')).text();
                return terms.includes('BSD 3-Clause License') && terms.includes('Shenzhen Zhongqing Robot Technology');
            }""")
            startup = page.evaluate("window.bootMessages")
            assert startup[-1] == "街景已显示" and page.evaluate(
                "!document.getElementById('root').inert"
            ), startup
            display = page.evaluate("""() => new Promise(done => {
                const sizes = new Set(), canvas = document.querySelector('canvas[aria-label="连续步行环境"]')
                let first, count = 0
                const measure = now => {
                    if (first === undefined) first = now
                    sizes.add(canvas.width+'x'+canvas.height)
                    if (now-first >= 2400) done({sizes:[...sizes], fps:Math.round(1000*count/(now-first))})
                    else { count++; requestAnimationFrame(measure) }
                }
                requestAnimationFrame(measure)
            })""")
            assert len(display["sizes"]) == 1 and display["fps"] > 0, display
            assets = [
                "runtime/citywalk.zip",
                "assets/people/portraits.glb",
                "assets/people/portraits.webp",
                "motor-worker.js",
                "assets/motor/policies.json",
                "assets/motor/reflexes.json",
                "assets/motor/walker.xml",
                "assets/motor/mujoco.wasm",
            ]
            hashes = page.evaluate(
                """async paths => Promise.all(paths.map(async name => {
                const response = await fetch('/'+name)
                if (!response.ok) throw Error(name)
                const digest = await crypto.subtle.digest('SHA-256',await response.arrayBuffer())
                return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
            }))""",
                assets,
            )
            assert hashes == [
                hashlib.sha256((ROOT / "dist" / name).read_bytes()).hexdigest()
                for name in assets
            ]

            children = psutil.Process(process.pid).children(recursive=True)
            images = [
                Path(p.exe())
                for p in children
                if p.is_running() and p.name().lower() == "msedgewebview2.exe"
            ]
            assert images
            cache = page.evaluate("""async () => {
                const name = (await caches.keys()).find(n => n.startsWith('citywalk-runtime-'))
                const cache = await caches.open(name)
                const parts = []
                for (const key of await cache.keys()) {
                    const bytes = await (await cache.match(key)).arrayBuffer()
                    const digest = await crypto.subtle.digest('SHA-256', bytes)
                    const sha = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('')
                    if (new URL(key.url).searchParams.get('sha256') !== sha) throw Error('Invalid cache')
                    parts.push([new URL(key.url).pathname.split('/').pop(), bytes.byteLength, sha])
                }
                return parts.sort()
            }""")
            assert [v[:2] for v in cache] == [
                ["pyodide.asm.wasm", 8645967],
                ["python_stdlib.zip", 2416866],
            ], cache
            assert not any(
                p.name().lower() in ("python.exe", "node.exe", "ssh.exe", "cmd.exe")
                for p in children
                if p.is_running()
            )
            assert page.locator(".wordmark").count() == 1
            assert all(
                s not in page.locator("body").inner_text()
                for s in ("众擎", "深圳", "福田", "EngineAI", "城市漫步", "WebSocket")
            )
            page.get_by_role("button", name="暂停", exact=True).click()
            page.get_by_role("button", name="继续", exact=True).wait_for()
            duration = page.locator(".metric").nth(1).inner_text()
            time.sleep(0.36)
            assert page.locator(".metric").nth(1).inner_text() == duration

            def eye_frame():
                return page.evaluate("document.querySelector('.eye-view').toDataURL()")

            dusk_eye = eye_frame()
            page.get_by_role("button", name="日光", exact=True).click()
            page.wait_for_function(
                "old => document.querySelector('.eye-view').toDataURL() !== old",
                arg=dusk_eye,
            )
            day_eye = eye_frame()
            page.get_by_role("button", name="跟随", exact=True).click()
            page.wait_for_timeout(300)
            assert eye_frame() == day_eye, "主相机切换改变了暂停时的头部视角"
            page.get_by_role("button", name="街区", exact=True).click()
            page.get_by_role("button", name="暮色", exact=True).click()
            page.wait_for_function(
                "old => document.querySelector('.eye-view').toDataURL() !== old",
                arg=day_eye,
            )
            page.get_by_role("button", name="继续", exact=True).click()
            page.get_by_role("button", name="暂停", exact=True).wait_for()
            page.get_by_role("button", name="临时任务", exact=True).click()
            page.get_by_role("button", name="去取快递", exact=True).click()
            wait_js(
                "document.querySelector('.task-status')?.textContent.includes('前往快递柜')",
                10,
            )
            page.get_by_role("button", name="临时任务", exact=True).click()
            page.get_by_role("button", name="取消任务", exact=True).click()
            wait_js("!document.querySelector('.task-status')", 10)
            assert page.locator(".viewport").bounding_box()["height"] > 320
            assert page.evaluate(
                "document.querySelector('.viewport canvas').getContext('webgl2') !== null"
            )
            origins = page.evaluate(
                "[...new Set(performance.getEntriesByType('resource').map(e=>new URL(e.name).origin))]"
            )
            assert all(
                x
                in (
                    "http://tauri.localhost",
                    "https://tauri.localhost",
                    "http://ipc.localhost",
                    "https://ipc.localhost",
                    "null",
                )
                for x in origins
            ), origins
            if not offline and capture == "depth":
                depth_stats["example"] = capture_depth_pair(page, wait_js)
            motor = None
            if capture == "motor":
                from verify_motor import inspect

                motor = inspect(page, capture=not offline, verify_all=offline)
            if not offline and capture == "street":
                # Keep the historical close/head motion samples at their original camera scale.
                page.get_by_role("button", name="跟随", exact=True).click()
                capture_walk(page)
                page.get_by_role("button", name="街区", exact=True).click()
                capture_shop_walk(page, wait_js)
                page.screenshot(
                    path=str(ROOT / ".cache/qa/portable-final.png"), timeout=20000
                )
            assert not errors, errors
            result = dict(
                mode=label,
                secondsToFirstMovement=ready,
                startup=startup,
                display=display,
                depth=depth_stats,
                motor=motor,
                runtime=str(images[0]),
                origins=origins,
                cache=cache,
                localAssets=dict(zip(assets, hashes)),
            )
            try:
                page.get_by_role("button", name="退出应用").click(no_wait_after=True)
            except PlaywrightError as exc:
                if "has been closed" not in str(exc):
                    raise
            assert process.wait(timeout=20) == 0
            print(json.dumps(result, ensure_ascii=False), flush=True)
            return result
    finally:
        if process.poll() is None:
            try:
                children = psutil.Process(process.pid).children(recursive=True)
            except psutil.NoSuchProcess:
                pass
            process.kill()
            for child in children:
                try:
                    child.kill()
                except psutil.NoSuchProcess:
                    pass
            process.wait(timeout=20)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", type=Path, default=ROOT / "CityWalk.exe")
    parser.add_argument(
        "--capture", choices=("motor", "depth", "street", "none"), default="motor"
    )
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(
        prefix="CityWalk-交付-", ignore_cleanup_errors=True
    ) as tmp:
        root = Path(tmp)
        folder = root / "交付文件"
        folder.mkdir()
        exe = folder / "CityWalk.exe"
        shutil.copy2(args.exe, exe)
        assert list(folder.iterdir()) == [exe]
        results = [
            launch(exe, root, "online-cold", False, args.capture),
            launch(exe, root, "offline-warm", True, args.capture),
        ]
        assert results[0]["cache"] == results[1]["cache"]
        assert list(folder.iterdir()) == [exe]
        (ROOT / ".cache/qa/portable-v041.json").write_text(
            json.dumps(results, ensure_ascii=False, indent=2), encoding="utf8"
        )


if __name__ == "__main__":
    main()
