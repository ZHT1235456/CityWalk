"""Exercise moving follow/head views and distant facades in the release web assets."""

import argparse
import json
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright
from verify_scene import QA, ROOT, QuietFiles


def run(baseline, assets):
    class ReleaseFiles(QuietFiles):
        def translate_path(self, path):
            current = Path(super().translate_path(path))
            if assets:
                saved = assets / current.relative_to(self.directory)
                if current.suffix in (".js", ".css", ".html") or current == Path(
                    self.directory
                ):
                    if saved.exists():
                        return str(saved)
            return str(current)

    server = ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(ReleaseFiles, directory=ROOT / "dist")
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"]
            )
            page = browser.new_page(
                viewport={"width": 1550, "height": 870}, device_scale_factor=1.5
            )
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "console",
                lambda m: errors.append(m.text) if m.type == "error" else None,
            )
            page.add_init_script(path=ROOT / "scripts/inspect-shell.js")
            page.add_init_script(path=ROOT / "scripts/inspect-buildings.js")
            page.add_init_script("""const Base = Worker; window.Worker = class extends Base {
              constructor(...args){super(...args);window.engine=this;this.addEventListener('message',e=>{
                if(e.data.type==='frame')window.f=e.data.data
              })}
            }""")
            page.goto(f"http://127.0.0.1:{server.server_port}")
            page.wait_for_function("window.testHeadCamera && window.f", timeout=120000)
            if not baseline:
                page.get_by_role("button", name="跟随", exact=True).click()
            page.evaluate("""() => {
              const c = window.testRenderer.domElement
              window.bufferSizes = [c.width+'x'+c.height]
              new MutationObserver(() => {
                const s=c.width+'x'+c.height
                if(window.bufferSizes.at(-1)!==s) window.bufferSizes.push(s)
              }).observe(c,{attributes:true,attributeFilter:['width','height']})
              engine.postMessage({type:'start'})
            }""")
            page.wait_for_function("f.timestamp >= 10", timeout=60000)
            sizes = page.evaluate("window.bufferSizes.slice()")
            page.evaluate("engine.postMessage({type:'pause'})")
            samples = {}
            for t in (1.4, 5.6, 8.4, 14.2):
                page.evaluate("t=>engine.postMessage({type:'seek',value:t})", t)
                page.wait_for_function("t=>f.timestamp===t", arg=t)
                page.wait_for_timeout(300)
                modes = ["follow", "head"]
                if t == 8.4:
                    modes += ["oblique", "skyline"]
                    if not baseline:
                        modes.extend(["shopfront", "apartment", "roof"])
                for mode in modes:
                    row = page.evaluate("mode=>sampleBuildings(mode)", mode)
                    samples[f"{t}-{mode}"] = row
                    assert row["surface"] > 150, (t, mode, row)
                if t == 8.4 and not baseline:
                    page.get_by_role("button", name="街区", exact=True).click()
                    for phase in ("日光", "暮色"):
                        page.get_by_role("button", name=phase, exact=True).click()
                        page.wait_for_timeout(350)
                        row = page.evaluate("sampleBuildings('street')")
                        assert row["surface"] > 150, (t, phase, row)
                        samples[f"{t}-street-{phase}"] = row
                    page.get_by_role("button", name="跟随", exact=True).click()
            browser.close()
        assert not errors, errors
        totals = {
            key: sum(row[key] for row in samples.values())
            for key in ("surface", "orderPixels", "shimmerPixels")
        }
        report = dict(sizes=sizes, samples=samples, totals=totals)
        QA.mkdir(exist_ok=True, parents=True)
        name = "buildings-before.json" if baseline else "buildings-current.json"
        (QA / name).write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(name, sizes, totals, flush=True)
        if not baseline:
            assert len(sizes) == 1, sizes
            # Compare rates so coverage changes at a silhouette by one pixel
            # do not make the result depend on a particular graphics driver.
            assert totals["orderPixels"] < totals["surface"] * 0.0006, totals
            assert totals["shimmerPixels"] < totals["surface"] * 0.04, totals
            assert all(
                1.4 < row["sampleScale"] < 1.6
                for view, row in samples.items()
                if view.endswith("-head")
            ), samples
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument(
        "--assets", type=Path, help="previous build directory for an A/B run"
    )
    args = parser.parse_args()
    run(args.baseline, args.assets.resolve() if args.assets else None)
