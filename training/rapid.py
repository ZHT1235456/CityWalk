"""Refine touchdown braking, torso twist, arm counterrotation and stance with full dynamics."""

import argparse
import json
import numpy as np
from motor import initial_policy, extend_policy
from train import HERE, save
from refine import evaluate, flip_start, select_bank


def run(generations, population):
    out = HERE / "rapid_bank.json"
    learned = json.loads(out.read_bytes()) if out.exists() else {}
    base = json.loads((HERE / "flip_bank.json").read_bytes())
    landing = extend_policy("balance", initial_policy("balance")[1], True)
    for turn in range(generations):
        for ix, key in enumerate(("side", "back", "front")):
            n = base[key]["width"]
            rec = learned.get(key, dict(generation=0, episodes=0, bank=[], width=n))
            epoch = rec["generation"]
            rng = np.random.default_rng(np.random.SeedSequence([8687, ix, epoch]))
            sources = rec.setdefault(
                "sources", [v["params"] for v in base[key]["bank"][:8]]
            )
            source = np.r_[
                sources[(epoch // 4) % len(sources)], [-0.9, 0, 0, 0, 0, 0, 0]
            ]
            scales = np.r_[
                np.ones(n) * 0.027,
                landing * 0.47,
                [0.72, 0.24, 0.26, 0.29, 0.32, 0.12, 0.14],
            ]
            if "mean" not in rec or epoch % 4 == 0:
                center = (
                    source
                    if epoch % 8 == 0 or not rec["bank"]
                    else np.array(
                        rec["bank"][(epoch // 4) % len(rec["bank"])]["params"]
                    )
                )
                std = scales.copy()
            else:
                center, std = np.array(rec["mean"]), np.array(rec["std"])
            noise = rng.standard_normal((population, len(center)))
            pop = center + noise * std
            for i in range(population):
                if i % 4 != 0:
                    pop[i, :n] = center[:n]
                if i % 5 == 0:
                    pop[i, n : n + 19] = center[n : n + 19]
            pop[0] = center
            train = [
                flip_start(key, int(s)) for s in rng.integers(231000, 254000, size=3)
            ]
            dev = [flip_start(key, 208000 + j) for j in range(18)]
            scores, hits = evaluate(key, pop, train, n, 2, True)
            fitness = 0.55 * scores.mean(1) + 0.45 * scores.max(1) + 3 * hits.sum(1)
            elite = pop[np.argsort(fitness)[-max(4, population // 6) :]]
            mean = 0.16 * center + 0.84 * elite.mean(0)
            pool = [elite[-1], elite[-2], mean]
            rows = []
            for c in pool:
                s, h = evaluate(key, [c], dev, n, 2, True)
                rows.append(
                    dict(
                        params=c.tolist(),
                        scores=s[0].round(5).tolist(),
                        hits=h[0].tolist(),
                    )
                )
            rec.update(
                generation=epoch + 1,
                mean=mean.tolist(),
                std=np.maximum(
                    scales * 0.16, 0.74 * std + 0.26 * elite.std(0)
                ).tolist(),
                bank=select_bank(rec["bank"] + rows, 14),
                episodes=rec["episodes"] + population * 3 + len(dev) * len(pool),
            )
            learned[key] = rec
            save(out, learned)
            if epoch % 4 == 0:
                print(
                    key,
                    "braking",
                    epoch + 1,
                    "covered",
                    np.any([r["hits"] for r in rec["bank"]], axis=0).sum(),
                    "/18",
                    flush=True,
                )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--generations", type=int, default=42)
    p.add_argument("--population", type=int, default=40)
    a = p.parse_args()
    run(a.generations, a.population)
