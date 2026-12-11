"""Train a diverse controller set against immediate landing and post-impact recovery objectives."""

import argparse
import json
from functools import lru_cache
import numpy as np
from motor import DT, FLIPS, Trial, initial_policy, extend_policy, measure, simulate
from train import CHECKPOINT, HERE, save


@lru_cache(maxsize=48)
def flip_start(task, seed):
    return Trial(task, int(seed))


def evaluate(task, vectors, trials, launch_size, threads, rapid=False):
    scores = np.zeros((len(vectors), len(trials)))
    passed = np.zeros_like(scores, dtype=bool)
    flip = task in FLIPS
    for k, trial in enumerate(trials):
        for i in range(0, len(vectors), 10):
            v = np.asarray(vectors[i : i + 10])
            st, se = simulate(
                task,
                v[:, :launch_size],
                [trial] * len(v),
                threads,
                landings=v[:, launch_size:] if flip else None,
            )
            for j, (states, sensors) in enumerate(zip(st, se)):
                reward, r = measure(task, trial, states, sensors)
                if r.get("solverFailure"):
                    scores[i + j, k] = -1e4
                    continue
                up = 1 - 2 * np.sum(states[:, 5:7] ** 2, axis=1)
                body = sensors[:, trial.sensor_indices[1]].max(axis=1) > 0.5
                feet = sensors[:, trial.sensor_indices[0]].max(axis=1) > 0.5
                linear = np.linalg.norm(states[:, 32:35], axis=1)
                angular = np.linalg.norm(states[:, 35:38], axis=1)
                quality = (
                    np.clip((up - 0.58) / 0.39, 0, 1)
                    * np.clip((states[:, 3] - 0.49) / 0.27, 0, 1)
                    * feet
                    * (~body)
                    / (1 + linear + 0.26 * angular)
                )
                if flip:
                    touched = r.get("touchdown")
                    at = (
                        min(len(up) - 65, round(touched / DT))
                        if touched is not None
                        else len(up) - 65
                    )
                    lag = r.get("landingLag")
                    hit = r.get("fast", False)
                    value = (
                        reward
                        + 6 * quality[at : at + 65].mean()
                        + 3 * quality[-120:].mean()
                        + 7 * r["success"]
                        + 13 * hit
                        - 3 * r["bodyHit"]
                    )
                    if lag is not None:
                        value += 4 * np.exp(-lag / 0.25)
                    if rapid:
                        z = min(len(up) - 2, at + 52)
                        value += (
                            12 * quality[z : z + 12].mean()
                            - min(angular[z], 8) * 0.6
                            - min(linear[z], 2) * 2
                        )
                        if lag is not None:
                            value += (
                                16 * np.exp(-max(0.0, lag - 0.15) / 0.21) + 20 * hit
                            )
                else:
                    stable = r["stableAt"]
                    target = 0.70 if task == "balance" else 2.50
                    hit = stable is not None and stable <= target
                    value = (
                        reward
                        + 3 * quality.mean()
                        + 3 * quality[-100:].mean()
                        + 9 * r["success"]
                        + 6 * hit
                    )
                    if stable is not None:
                        value += 5 * np.exp(-stable / target)
                scores[i + j, k] = value
                passed[i + j, k] = hit
    return scores, passed


def select_bank(entries, limit):
    # Greedy marginal coverage preserves alternatives that recover different impact poses.
    unique = {}
    for row in entries:
        unique[tuple(row["params"])] = row
    candidates = list(unique.values())
    covered = np.zeros(len(candidates[0]["hits"]), bool)
    chosen = []
    while candidates and len(chosen) < limit:
        best = max(
            range(len(candidates)),
            key=lambda i: (
                np.count_nonzero(np.array(candidates[i]["hits"]) & ~covered),
                sum(candidates[i]["hits"]),
                np.mean(candidates[i]["scores"]),
            ),
        )
        row = candidates.pop(best)
        chosen.append(row)
        covered |= row["hits"]
    return chosen


def run(args):
    checkpoint = json.loads(CHECKPOINT.read_bytes())["tasks"]
    flip = args.family == "flip"
    tasks = FLIPS if flip else ("balance", "prone", "supine", "sideup")
    output = HERE / ("flip_bank.json" if flip else "contact_bank.json")
    log = json.loads(output.read_bytes()) if output.exists() else {}
    if not flip:
        from collisions import training_sets

        train_sets, dev_sets = training_sets(checkpoint)
    for epoch in range(args.generations):
        for ix, task in enumerate(tasks):
            start = np.array(checkpoint[task]["best"])
            n = len(start)
            base, scale = initial_policy(task)
            if len(scale) != n:
                scale = extend_policy(task, scale, True)
            if flip:
                start = np.r_[start, checkpoint[task]["landing"]]
                landing_scale = extend_policy(
                    "balance", initial_policy("balance")[1], True
                )
                scale = np.r_[scale * 0.23, landing_scale * 0.75]
            else:
                scale = scale * (0.95 if task == "balance" else 0.63)
            rec = log.get(
                task,
                dict(
                    generation=0,
                    episodes=0,
                    bank=[],
                    mean=start.tolist(),
                    std=scale.tolist(),
                ),
            )
            gen = rec["generation"]
            rng = np.random.default_rng(
                np.random.SeedSequence([2981 if flip else 6613, gen, ix])
            )
            if flip:
                dev = [flip_start(task, 208000 + j) for j in range(18)]
                train = [
                    flip_start(task, int(s)) for s in rng.integers(180000, 203000, 3)
                ]
            else:
                dev = dev_sets[task]
                train = [
                    train_sets[task][i]
                    for i in rng.choice(len(train_sets[task]), 3, replace=False)
                ]
            bank = rec["bank"]
            center = np.asarray(rec["mean"])
            std = np.asarray(rec["std"])
            if gen % 6 == 0 and bank:
                seed = bank[(gen // 6) % len(bank)]["params"]
                center = np.array(seed)
                std = np.maximum(std, scale * (0.65 if gen % 12 == 0 else 0.35))
            noise = rng.standard_normal((args.population, len(start)))
            population = center + noise * std
            population[0] = center
            for j in range(1, len(population)):
                if j % 3 == 0 and bank:
                    parent = np.asarray(bank[int(rng.integers(len(bank)))]["params"])
                    population[j] = parent + noise[j] * scale * (
                        0.15 if j % 2 else 0.65
                    )
                if flip and j % 4 == 1:
                    population[j, :n] = center[:n]
                elif flip and j % 4 == 2:
                    # Keep the learned launch and search tuck, extension and impact feedback together.
                    w = (n - 5) // 4
                    population[j, : 5 + 2 * w] = center[: 5 + 2 * w]
            sc, h = evaluate(task, population, train, n, args.threads)
            elite = population[
                np.argsort(sc.mean(1) + 2 * h.mean(1))[-max(4, len(population) // 6) :]
            ]
            mean = 0.18 * center + 0.82 * elite.mean(0)
            trials = (
                [elite[-1], elite[-2], mean]
                if bank
                else [start, elite[-1], elite[-2], mean]
            )
            # Isolated rollouts avoid mixing different controller feedback schedules during selection.
            best_rows = []
            for cand in trials:
                values, hits = evaluate(task, [cand], dev, n, args.threads)
                best_rows.append(
                    dict(
                        params=cand.tolist(),
                        scores=values[0].round(5).tolist(),
                        hits=hits[0].tolist(),
                    )
                )
            rec.update(
                generation=gen + 1,
                episodes=rec["episodes"]
                + len(train) * len(population)
                + len(dev) * len(trials),
                mean=mean.tolist(),
                std=np.maximum(scale * 0.12, 0.77 * std + 0.23 * elite.std(0)).tolist(),
                width=n,
                bank=select_bank(bank + best_rows, 14),
            )
            log[task] = rec
            save(output, log)
            if (gen + 1) % 4 == 0 or gen == 0:
                hits = np.array([c["hits"] for c in rec["bank"]])
                print(
                    task,
                    gen + 1,
                    rec["episodes"],
                    "covered",
                    int(hits.any(0).sum()),
                    "/",
                    len(dev),
                    "single",
                    int(hits[0].sum()),
                    flush=True,
                )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--family", choices=["flip", "contact"], required=True)
    p.add_argument("--generations", type=int, default=52)
    p.add_argument("--population", type=int, default=36)
    p.add_argument("--threads", type=int, default=3)
    run(p.parse_args())
