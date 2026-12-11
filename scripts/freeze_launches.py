"""Select street preparation states on the same WebAssembly/Edge solver shipped in the EXE."""

import hashlib
import json
import sys
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from playwright.sync_api import sync_playwright
from verify_scene import ROOT, QuietFiles
from verify_reflexes import run_batch

sys.path.insert(0, str(ROOT / "training"))
from export import condition
from motor import Trial
from train import save


def run():
    folder = ROOT / "public"
    path = folder / "assets/motor/reflexes.json"
    pack = json.loads(path.read_bytes())

    def verified(page, key, group):
        jobs = [
            dict(type="flip_check", task=key, condition=c, mode="bank") for c in group
        ]
        output = run_batch(page, jobs)
        return [
            dict(c, choice=r["pick"], verifiedLag=r["lag"])
            for c, r in zip(group, output)
            if r["pick"] >= 0
        ]

    with ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(QuietFiles, directory=folder)
    ) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge")
                page = browser.new_page()
                page.goto(f"http://127.0.0.1:{server.server_port}/notices.html")
                for key, initial in pack["launch"].items():
                    chosen = verified(page, key, initial)
                    if len(chosen) < 8:
                        specialists = ROOT / "training" / (key + "_specialists.json")
                        if specialists.exists():
                            seeds = [
                                r["seed"]
                                for r in json.loads(specialists.read_bytes())["entries"]
                            ]
                            known = {c["seed"] for c in initial}
                            group = [
                                condition(Trial(key, s))
                                for s in seeds
                                if s not in known
                            ]
                            if group:
                                chosen += verified(page, key, group)
                    for offset in range(0, 384, 24):
                        if len(chosen) >= 8:
                            break
                        group = [
                            condition(Trial(key, 530000 + offset + i))
                            for i in range(24)
                        ]
                        chosen += verified(page, key, group)
                    if len(chosen) < 8:
                        raise RuntimeError(
                            f"{key} has only {len(chosen)} validated development launches"
                        )
                    pack["launch"][key] = chosen[:8]
                    print(
                        key,
                        [(c["seed"], round(c["verifiedLag"], 3)) for c in chosen[:8]],
                        flush=True,
                    )
                browser.close()
        finally:
            server.shutdown()
    pack.pop("revision")
    pack["revision"] = hashlib.sha256(
        json.dumps(pack, separators=(",", ":")).encode()
    ).hexdigest()[:16]
    save(path, pack)
    print("frozen", pack["revision"], flush=True)


if __name__ == "__main__":
    run()
