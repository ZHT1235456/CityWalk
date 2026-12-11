"""Cross-train side landings on randomized starts using successful single-start controllers."""

import argparse
import json
import numpy as np
from motor import initial_policy, extend_policy
from train import HERE, save
from refine import evaluate, flip_start, select_bank


def run(generations):
    task = "side"
    source = json.loads((HERE / "side_specialists.json").read_bytes())
    parents = [np.array(p["params"]) for p in source["entries"]]
    width = source["width"]
    dev = [flip_start(task, 208000 + j) for j in range(18)]
    path = HERE / "side_transfer.json"
    trained = (
        json.loads(path.read_bytes())
        if path.exists()
        else dict(bank=[], episodes=0, generation=0)
    )
    scale = np.r_[
        np.zeros(5),
        np.full(width - 5, 0.033),
        extend_policy("balance", initial_policy("balance")[1], True) * 0.34,
        [0.32, 0.14, 0.14, 0.16, 0.18, 0.08, 0.09],
    ]
    for turn in range(generations):
        gen = trained["generation"]
        rng = np.random.default_rng(np.random.SeedSequence([19672, gen]))
        if gen % 3 or not trained["bank"]:
            center = parents[(gen // 2) % len(parents)]
        else:
            center = np.array(
                trained["bank"][(gen // 3) % len(trained["bank"])]["params"]
            )
        group = center + rng.normal(size=(32, len(center))) * scale * rng.uniform(
            0.45, 1.6
        )
        group[::3, :width] = center[:width]
        group[1::3, width:] = center[width:]
        group[0] = center
        train = [flip_start(task, int(i)) for i in rng.integers(281000, 302000, 4)]
        scores, hits = evaluate(task, group, train, width, 3, True)
        merit = scores.mean(1) + 0.25 * scores.max(1) + 10 * hits.mean(1)
        elite = group[np.argsort(merit)[-5:]]
        proposals = [elite[-1], elite[-2], elite.mean(0)]
        if not trained["bank"]:
            proposals += parents
        rows = []
        for proposal in proposals:
            score, hit = evaluate(task, [proposal], dev, width, 3, True)
            rows.append(
                dict(
                    params=proposal.tolist(),
                    scores=score[0].round(5).tolist(),
                    hits=hit[0].tolist(),
                )
            )
        trained["bank"] = select_bank(trained["bank"] + rows, 16)
        trained["generation"] += 1
        trained["episodes"] += len(group) * len(train) + len(proposals) * len(dev)
        save(path, trained)
        if gen % 5 == 0:
            print(
                "side transfer",
                gen + 1,
                "covered",
                np.any([r["hits"] for r in trained["bank"]], axis=0).sum(),
                "/18",
                flush=True,
            )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--generations", type=int, default=30)
    run(p.parse_args().generations)
