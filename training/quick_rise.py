"""Train shorter support, roll and stand phases on states produced by physical impacts."""

import argparse
import json
import numpy as np
from collisions import collect
from motor import SEEDS, initial_policy, extend_policy
from refine import evaluate, select_bank
from train import CHECKPOINT, HERE, save


def profile(source, target, params):
    vector = np.asarray(params)
    source_time = np.asarray(SEEDS[source][0])
    target_time = np.asarray(SEEDS[target][0])
    old = vector[5:].reshape(4, -1)
    width = 13 if target == "sideup" else 7
    knots = np.zeros((4, width))
    n = min(width, old.shape[1])
    knots[:, :n] = old[:, :n]
    return np.r_[vector[:5] + np.log(source_time / target_time), knots.ravel()]


def run(generations):
    base = json.loads((HERE / "contact_bank.json").read_bytes())
    old = json.loads(CHECKPOINT.read_bytes())["tasks"]["balance"]["best"]
    train = collect(350016, 28, old)
    dev = collect(410016, 16, old)
    path = HERE / "rise_bank.json"
    log = json.loads(path.read_bytes()) if path.exists() else {}
    for turn in range(generations):
        for ti, key in enumerate(("sideup", "prone", "supine")):
            rec = log.get(key, dict(episodes=0, generation=0, bank=[]))
            g = rec["generation"]
            rng = np.random.default_rng(np.random.SeedSequence([871153, ti, g]))
            if g % 4 == 0 or not rec["bank"]:
                source = (
                    ("supine", "prone", "sideup")[(g // 4) % 3]
                    if key == "sideup"
                    else key
                )
                parent = base[source]["bank"][(g // 3) % len(base[source]["bank"])][
                    "params"
                ]
                center = profile(source, key, parent)
            else:
                center = np.array(
                    rec["bank"][(g // 2) % min(5, len(rec["bank"]))]["params"]
                )
            width = len(center)
            scale = initial_policy(key)[1]
            if len(scale) != width:
                scale = extend_policy(key, scale, True)
            group = center + rng.normal(size=(28, width)) * scale * 0.26
            group[:, :5] -= rng.uniform(0.04, 0.24, (len(group), 1))
            group[::3, 5:] = center[5:]
            group[0] = center
            ts = [train[key][i] for i in rng.choice(len(train[key]), 3, replace=False)]
            scores, hits = evaluate(key, group, ts, width, 3)
            merit = scores.mean(1) + 0.3 * scores.max(1) + 7 * hits.mean(1)
            elite = group[np.argsort(merit)[-5:]]
            candidates = [elite[-1], elite[-2], elite.mean(0)]
            if not rec["bank"]:
                candidates.append(center)
            rows = []
            for p in candidates:
                score, hit = evaluate(key, [p], dev[key], width, 2)
                rows.append(
                    dict(
                        params=p.tolist(),
                        scores=score[0].round(5).tolist(),
                        hits=hit[0].tolist(),
                    )
                )
            rec["bank"] = select_bank(rec["bank"] + rows, 10)
            rec["episodes"] += len(group) * len(ts) + len(candidates) * len(dev[key])
            rec["generation"] += 1
            log[key] = rec
            save(path, log)
            if g % 5 == 0:
                print(
                    key,
                    "quick rise",
                    g + 1,
                    np.any([r["hits"] for r in rec["bank"]], axis=0).sum(),
                    "/16",
                    flush=True,
                )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--generations", type=int, default=22)
    run(p.parse_args().generations)
