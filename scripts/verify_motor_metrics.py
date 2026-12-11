"""Evaluate the frozen, packaged controller in Edge/WASM on the exact native holdout starts."""

import json
import sys
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from statistics import median

from playwright.sync_api import sync_playwright
from verify_scene import ROOT, QuietFiles
from verify_motor import open_physics_worker

sys.path.insert(0, str(ROOT / "training"))
from motor import initial_policy, extend_policy
from train import save


def run():
    target = ROOT / "public/assets/motor/policies.json"
    pack = json.loads(target.read_bytes())
    result = {"version": pack["revision"], "physics": pack["physics"], "tasks": {}}
    handler = partial(QuietFiles, directory=ROOT / "public")
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge")
                page = browser.new_page()
                page.goto(f"http://127.0.0.1:{server.server_port}/notices.html")
                open_physics_worker(page)
                for task, entry in pack["tasks"].items():
                    original, _ = initial_policy(task)
                    if len(original) != len(entry["params"]):
                        original = extend_policy(task, original)
                    suites = [
                        set(e["seed"] for e in entry[k])
                        for k in ("train", "validation", "test")
                    ]
                    assert all(
                        not (v & w)
                        for i, v in enumerate(suites)
                        for w in suites[i + 1 :]
                    )
                    assert min(suites[2]) >= 890000
                    runs = page.evaluate(
                        """async ({task,count,baseline,baselineLanding})=>{
                      const runs=[]
                      for(let i=0;i<count;i++){
                        const base=await motorRequest({type:'test',task,index:i,params:baseline,landing:baselineLanding})
                        const fit=await motorRequest({type:'test',task,index:i})
                        runs.push([base.success,fit])
                      }
                      return runs
                    }""",
                        dict(
                            task=task,
                            count=len(entry["test"]),
                            baseline=original.tolist(),
                            baselineLanding=extend_policy(
                                "balance", initial_policy("balance")[0]
                            ).tolist()
                            if entry.get("landing")
                            else None,
                        ),
                    )
                    good = [r["stableAt"] for _, r in runs if r["success"]]
                    native = entry.get("nativeReport", entry["report"])
                    web = dict(
                        total=len(runs),
                        baseline=sum(base for base, _ in runs),
                        passed=len(good),
                        medianSeconds=median(good) if good else None,
                        firstPass=next(
                            (i for i, (_, s) in enumerate(runs) if s["success"]), None
                        ),
                    )
                    agree = sum(
                        r["success"] == n["success"]
                        for (_, r), n in zip(runs, entry["results"])
                    )
                    result["tasks"][task] = dict(
                        trainingEpisodes=entry["episodes"],
                        generations=entry["epochs"],
                        landingGenerations=entry.get("landingEpochs", 0),
                        native=native,
                        desktop=web,
                        agree=agree,
                        tests=[
                            dict(
                                seed=c["seed"],
                                baseline=b,
                                passed=r["success"],
                                reason=r["reason"],
                                stableAt=r["stableAt"],
                                airborneDegrees=round(r["airDegrees"], 2),
                                flight=round(r["flight"], 3),
                            )
                            for (b, r), c in zip(runs, entry["test"])
                        ],
                    )
                    entry["nativeReport"] = native
                    entry["report"] = web
                    print(task, web, "native agreement", agree, flush=True)
                browser.close()
        finally:
            server.shutdown()
    save(target, pack)
    save(ROOT / "training/evaluation.json", result)


if __name__ == "__main__":
    run()
