"""Evaluate fixed post-impact states and strict touchdown stabilization using the packaged WASM."""

import argparse
import json
import math
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from playwright.sync_api import sync_playwright
from verify_scene import ROOT, QA, QuietFiles


def run_batch(page, jobs, workers=3):
    return page.evaluate(
        """async ({jobs,workers}) => {
      const output=new Array(jobs.length)
      let head=0
      async function run(){
        const w=new Worker('/motor-worker.js',{type:'module'})
        try{
          while(head<jobs.length){
            const i=head++, job=jobs[i]
            output[i]=await new Promise((resolve,reject)=>{
              w.onmessage=({data})=>{if(data.type==='error')reject(Error(data.message))
                else{const {parts,joints,type,requestId,...metrics}=data;resolve(metrics)}}
              w.onerror=e=>reject(Error(e.message))
              w.postMessage(job)
            })
          }
        }finally{w.terminate()}
      }
      await Promise.all(Array.from({length:workers},run))
      return output
    }""",
        dict(jobs=jobs, workers=workers),
    )


def percentile(vals, q):
    if not vals:
        return None
    a = sorted(vals)
    x = q * (len(a) - 1)
    return round(a[math.floor(x)] * (1 - x % 1) + a[math.ceil(x)] * (x % 1), 3)


def summarize_impact(data):
    fell = [r for r in data if r["response"]["fell"]]
    stood = [r for r in fell if r["response"]["settled"]]
    durations = [r["response"]["recoveryTime"] for r in stood]
    all_times = [
        r["response"]["stableAt"] + r["impact"]["elapsed"]
        for r in data
        if r["response"]["settled"]
    ]
    return dict(
        total=len(data),
        standing=sum(r["response"]["settled"] for r in data),
        fell=len(fell),
        stayedUp=sum(
            not r["response"]["fell"] and r["response"]["settled"] for r in data
        ),
        rose=len(stood),
        fastRise=sum(x <= 2.50 for x in durations),
        medianRise=percentile(durations, 0.5),
        p90Rise=percentile(durations, 0.9),
        medianFromImpact=percentile(all_times, 0.5),
    )


def run(preview=False):
    samples = json.loads(
        (
            QA / ("reflex-preview.json" if preview else "reflex-heldout.json")
        ).read_bytes()
    )
    pack = json.loads((ROOT / "public/assets/motor/reflexes.json").read_bytes())
    report = dict(
        revision=pack["revision"],
        threshold=pack["threshold"],
        extraEpisodes=pack["additionalEpisodes"],
        flips={},
        impact={},
        floors={},
    )
    with ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(QuietFiles, directory=ROOT / "public")
    ) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge")
                page = browser.new_page()
                page.goto(f"http://127.0.0.1:{server.server_port}/notices.html")
                report["launch"] = {}
                for task, group in pack["launch"].items():
                    actual = run_batch(
                        page,
                        [
                            dict(type="perform", task=task, sequence=i)
                            for i in range(len(group))
                        ],
                    )
                    report["launch"][task] = [
                        dict(
                            seed=c["seed"],
                            passed=r["passed"] and r.get("launchSeed") == c["seed"],
                            lag=r.get("lag"),
                        )
                        for c, r in zip(group, actual)
                    ]
                    if not all(r["passed"] for r in report["launch"][task]):
                        raise RuntimeError(
                            f"Packaged launch {task}: {report['launch'][task]}"
                        )
                print(
                    "street starts",
                    {k: len(v) for k, v in report["launch"].items()},
                    flush=True,
                )
                for task, cases in samples["flips"].items():
                    jobs = [
                        dict(type="flip_check", task=task, condition=c, mode=mode)
                        for c in cases
                        for mode in ("previous", "single", "bank")
                    ]
                    results = run_batch(page, jobs)
                    rows = [
                        dict(
                            seed=c["seed"],
                            previous=results[3 * i],
                            single=results[3 * i + 1],
                            bank=results[3 * i + 2],
                        )
                        for i, c in enumerate(cases)
                    ]
                    summary = {}
                    for mode in ("previous", "single", "bank"):
                        subset = [r[mode] for r in rows]
                        lag = [r["lag"] for r in subset if r["pick"] >= 0]
                        summary[mode] = dict(
                            total=len(rows),
                            clean=sum(r["clean"] for r in subset),
                            fast=len(lag),
                            rejected=len(rows) - len(lag),
                            medianLag=percentile(lag, 0.5),
                            p90Lag=percentile(lag, 0.9),
                            maxLag=max(lag, default=None),
                        )
                    print(task, summary, flush=True)
                    report["flips"][task] = dict(summary=summary, tests=rows)
                cases = samples["impacts"]
                for mode in ("previous", "bank"):
                    rows = []
                    for i in range(0, len(cases), 12):
                        group = cases[i : i + 12]
                        results = run_batch(
                            page,
                            [
                                dict(type="impact_check", condition=c, mode=mode)
                                for c in group
                            ],
                        )
                        rows += [
                            dict(seed=c["seed"], impact=c["impact"], response=r)
                            for c, r in zip(group, results)
                        ]
                    grouped = {
                        field: {
                            str(v): summarize_impact(
                                [r for r in rows if r["impact"][field] == v]
                            )
                            for v in sorted({r["impact"][field] for r in rows})
                        }
                        for field in ("site", "sector", "initial", "level", "pulses")
                    }
                    report["impact"][mode] = dict(
                        summary=summarize_impact(rows), groups=grouped, tests=rows
                    )
                    print(
                        "collision", mode, report["impact"][mode]["summary"], flush=True
                    )
                for task, group in samples["floors"].items():
                    tested = {}
                    for mode in ("previous", "bank"):
                        results = run_batch(
                            page,
                            [
                                dict(type="floor_check", condition=c, mode=mode)
                                for c in group
                            ],
                        )
                        rows = [
                            dict(
                                seed=c["seed"],
                                sideSign=c["sideSign"],
                                impact=c["impact"],
                                response=r,
                            )
                            for c, r in zip(group, results)
                        ]
                        summary = summarize_impact(rows)
                        summary.pop("medianFromImpact")
                        tested[mode] = dict(summary=summary, tests=rows)
                    report["floors"][task] = tested
                    print(
                        "matched floor",
                        task,
                        {m: d["summary"] for m, d in tested.items()},
                        flush=True,
                    )
                browser.close()
        finally:
            server.shutdown()
    file = (
        QA / "reflex-preview-results.json"
        if preview
        else ROOT / "training/reflex_evaluation.json"
    )
    file.write_text(
        json.dumps(report, ensure_ascii=False, separators=(",", ":")), encoding="utf8"
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--preview", action="store_true")
    run(p.parse_args().preview)
