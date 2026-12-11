"""Freeze the controller banks; choose physically verified launch postures on development seeds."""

import argparse
import hashlib
import json
import numpy as np
from motor import FLIPS, TASKS, Trial, simulate, measure
from collisions import impact, collect
from refine import select_bank
from export import DEST, condition
from train import HERE, CHECKPOINT, save


def run(preview=False, cases_only=False):
    if not cases_only:
        flips = json.loads((HERE / "flip_bank.json").read_bytes())
        contact = json.loads((HERE / "contact_bank.json").read_bytes())
        rapid = (
            json.loads((HERE / "rapid_bank.json").read_bytes())
            if (HERE / "rapid_bank.json").exists()
            else {}
        )
        rises_path = HERE / "rise_bank.json"
        rises = json.loads(rises_path.read_bytes()) if rises_path.exists() else {}
        banks = {}
        rehearsals = {}
        extra = 0
        for task in TASKS:
            rec = (flips if task in FLIPS else contact)[task]
            rows = rec["bank"]
            extra += rec["episodes"]
            if task in rises:
                rows = select_bank(rows + rises[task]["bank"], 19)
                extra += rises[task]["episodes"]
            if task in rapid:
                rows = select_bank(rows + rapid[task]["bank"], 20)
                extra += rapid[task]["episodes"]
            transfer = HERE / (task + "_transfer.json")
            if task in FLIPS and transfer.exists():
                multi = json.loads(transfer.read_bytes())
                rows = select_bank(rows + multi["bank"], 24)
                extra += multi["episodes"]
            n = rec["width"]
            banks[task] = [
                dict(params=r["params"][:n], landing=r["params"][n:] or None)
                for r in rows
            ]
            specialists = HERE / (task + "_specialists.json")
            if task in FLIPS and specialists.exists():
                tuned = json.loads(specialists.read_bytes())
                extra += tuned["episodes"]
                rehearsals[task] = []
                for entry in tuned["entries"]:
                    pi = len(banks[task])
                    vec = entry["params"]
                    banks[task].append(dict(params=vec[:n], landing=vec[n:]))
                    rehearsals[task].append((entry["seed"], pi))
        starts = {}
        for task in FLIPS:
            found = []
            for offset in range(0, 48 if preview else 480, 24):
                trials = [Trial(task, 520000 + offset + i) for i in range(24)]
                used = set()
                for pi, p in enumerate(banks[task]):
                    remaining = [(i, t) for i, t in enumerate(trials) if i not in used]
                    if not remaining:
                        break
                    selected = [t for _, t in remaining]
                    st, se = simulate(
                        task,
                        [np.array(p["params"])] * len(selected),
                        selected,
                        threads=3,
                        landings=[p["landing"]] * len(selected),
                    )
                    for (i, t), a, b in zip(remaining, st, se):
                        result = measure(task, t, a, b)[1]
                        if result.get("fast"):
                            found.append(
                                dict(
                                    **condition(t),
                                    choice=pi,
                                    verifiedLag=result["landingLag"],
                                )
                            )
                            used.add(i)
                            if len(found) >= 8:
                                break
                    if len(found) >= 8:
                        break
                if len(found) >= 8:
                    break
            if len(found) < 8:
                for seed, pi in rehearsals.get(task, []):
                    t = Trial(task, seed)
                    p = banks[task][pi]
                    st, se = simulate(
                        task, [np.array(p["params"])], [t], landings=[p["landing"]]
                    )
                    result = measure(task, t, st[0], se[0])[1]
                    if result.get("fast"):
                        found.append(
                            dict(
                                **condition(t),
                                choice=pi,
                                verifiedLag=result["landingLag"],
                            )
                        )
            if not found and not preview:
                raise RuntimeError("No verified launch condition for " + task)
            starts[task] = found
            print(task, len(found), "verified starts", flush=True)
        m = Trial("front", 520000).model
        pack = dict(
            tasks=banks,
            launch=starts,
            threshold=0.25,
            additionalEpisodes=extra,
            bodies={m.body(i).name: i for i in range(m.nbody)},
        )
        pack["revision"] = hashlib.sha256(
            json.dumps(pack, separators=(",", ":")).encode()
        ).hexdigest()[:16]
        save(DEST / "reflexes.json", pack)
        print("revision", pack["revision"], "additional episodes", extra, flush=True)
    count = 8 if preview else 96
    fbase = 852000 if preview else 961000
    ibase = 868032 if preview else 972000
    cases = {k: [condition(Trial(k, fbase + i)) for i in range(count)] for k in FLIPS}
    impacts = []
    for i in range(count):
        c = impact(ibase + i)
        impacts.append(
            dict(
                **condition(c),
                impact=c.impact,
                contactBeforeEnd=None
                if c.impact["firstContact"] is None
                else round(c.impact["firstContact"] - c.impact["elapsed"], 3),
                bodyContact=bool(c.initial.sensordata[c.sensor_indices[1]].any()),
            )
        )
    base = json.loads(CHECKPOINT.read_bytes())["tasks"]["balance"]["best"]
    fallen = collect(1072032 if not preview else 870048, 16 if not preview else 2, base)
    floors = {
        task: [
            dict(**condition(t), impact=t.impact, bodyContact=True)
            for t in fallen[task]
        ]
        for task in ("supine", "prone", "sideup")
    }
    (HERE.parent / ".cache/qa").mkdir(parents=True, exist_ok=True)
    save(
        HERE.parent
        / ".cache/qa"
        / ("reflex-preview.json" if preview else "reflex-heldout.json"),
        dict(flips=cases, impacts=impacts, floors=floors),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--cases-only", action="store_true")
    opts = parser.parse_args()
    run(opts.preview, opts.cases_only)
