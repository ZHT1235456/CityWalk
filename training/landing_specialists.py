"""Optimize the settling margin on individual rehearsal conditions, then cross-check transfer."""

import argparse
import json
import numpy as np
from motor import DT, Trial, simulate, measure, initial_policy, extend_policy
from train import HERE, save


def fitness(task, policies, t, n):
    fitness = []
    lags = []
    for i in range(0, len(policies), 12):
        ps = policies[i : i + 12]
        st, se = simulate(
            task,
            [x[:n] for x in ps],
            [t] * len(ps),
            threads=2,
            landings=[x[n:] for x in ps],
        )
        for a, c in zip(st, se):
            _, v = measure(task, t, a, c)
            if not v.get("success"):
                fitness.append(-45.0 + min(v.get("airDegrees", 0), 360) * 0.025)
                lags.append(None)
                continue
            lag = v["landingLag"]
            land = int(round(v["touchdown"] / DT))
            tail = a[min(len(a) - 6, land + round(0.19 / DT)) :]
            velo = np.linalg.norm(tail[:, 32:35], axis=1)
            gyro = np.linalg.norm(tail[:, 35:38], axis=1)
            up = 1 - 2 * np.sum(tail[:, 5:7] ** 2, axis=1)
            loss = (
                np.maximum(0, velo / 0.40 - 1)
                + np.maximum(0, gyro / 1.12 - 1)
                + np.maximum(0, 0.93 - up) * 12
            )
            fitness.append(
                40.0
                - 45 * lag
                - 3 * np.max(loss)
                - 7 * np.mean(loss[:100])
                + 5 * v["fast"]
            )
            lags.append(lag)
    return np.array(fitness), lags


def run(task, epochs, count):
    output = HERE / (task + "_specialists.json")
    rec = (
        json.loads(output.read_bytes())
        if output.exists()
        else {"episodes": 0, "entries": []}
    )
    bank = json.loads((HERE / "rapid_bank.json").read_bytes())[task]
    n = bank["width"]
    if not rec["entries"]:
        starts = [Trial(task, i) for i in range(278000, 278080)]
        best = [None] * len(starts)
        for p in bank["bank"][:11]:
            v = np.array(p["params"])
            for i in range(0, len(starts), 16):
                ts = starts[i : i + 16]
                states, contacts = simulate(
                    task, [v[:n]] * len(ts), ts, 2, landings=[v[n:]] * len(ts)
                )
                for j, (t, a, c) in enumerate(zip(ts, states, contacts), i):
                    r = measure(task, t, a, c)[1]
                    if r.get("success") and (
                        best[j] is None or r["landingLag"] < best[j][0]
                    ):
                        best[j] = (r["landingLag"], t.seed, v.tolist())
        pool = sorted(x for x in best if x)
        if len(pool) < count:
            raise RuntimeError("No clean starting policies")
        for lag, seed, v in pool[:count]:
            rec["entries"].append(dict(seed=seed, params=v, lag=lag, generation=0))
        rec["episodes"] += len(starts) * min(11, len(bank["bank"]))
        rec["width"] = n
        save(output, rec)
        print("initial", task, [r["lag"] for r in rec["entries"]], flush=True)
    base_scale = extend_policy("balance", initial_policy("balance")[1], True)
    for turn in range(epochs):
        for index, r in enumerate(rec["entries"]):
            t = Trial(task, r["seed"])
            step = r["generation"]
            rng = np.random.default_rng(np.random.SeedSequence([4951, index, step]))
            best = np.array(r["params"])
            center = np.array(r.get("mean", best))
            scale = np.r_[
                np.zeros(5),
                np.full(n - 5, 0.038),
                base_scale * 0.48,
                [0.55, 0.21, 0.21, 0.22, 0.28, 0.10, 0.12],
            ]
            std = np.array(r.get("std", scale))
            if step % 8 == 0:
                center = best
                std = np.maximum(std, scale * 0.42)
            noise = rng.standard_normal((32, len(best)))
            values = center + noise * std
            values[::3] = best + noise[::3] * std * 0.52
            # Fixed knot times make all feedback boundaries identical inside each batch.
            values[:, :5] = best[:5]
            values[0] = best
            values[1::3, :n] = best[:n]
            scores, lags = fitness(task, values, t, n)
            elite = values[np.argsort(scores)[-6:]]
            j = int(np.argmax(scores))
            r.update(
                params=values[j].tolist(),
                lag=lags[j],
                generation=step + 1,
                mean=(0.25 * center + 0.75 * elite.mean(0)).tolist(),
                std=np.maximum(scale * 0.10, 0.71 * std + 0.29 * elite.std(0)).tolist(),
            )
            rec["episodes"] += len(values)
        save(output, rec)
        if turn % 4 == 0:
            print(task, turn + 1, [r["lag"] for r in rec["entries"]], flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--task", choices=["side", "back", "front"], default="side")
    p.add_argument("--epochs", type=int, default=32)
    a = p.parse_args()
    run(a.task, a.epochs, 5)
