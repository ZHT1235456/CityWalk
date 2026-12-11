"""Fit a contact-triggered landing controller while keeping the learned takeoff fixed."""

import argparse
import json
import numpy as np
from motor import FLIPS, Trial, extend_policy, initial_policy, measure, simulate
from train import CHECKPOINT, save


def evaluate(task, launch, candidates, seeds):
    scores = np.zeros(len(candidates))
    passed = np.zeros(len(candidates))
    for seed in seeds:
        trial = Trial(task, int(seed))
        for i in range(0, len(candidates), 14):
            batch = candidates[i : i + 14]
            states, contacts = simulate(
                task, [launch] * len(batch), [trial] * len(batch), landings=batch
            )
            for j, (state, sens) in enumerate(zip(states, contacts)):
                reward, r = measure(task, trial, state, sens)
                if not r.get("solverFailure"):
                    up = 1 - 2 * np.sum(state[:, 5:7] ** 2, axis=1)
                    support = sens[:, trial.sensor_indices[0]].any(axis=1)
                    speed = np.linalg.norm(state[:, 32:35], axis=1)
                    rotation = np.linalg.norm(state[:, 35:38], axis=1)
                    settled = (
                        np.clip((up - 0.6) / 0.35, 0, 1)
                        * np.clip((state[:, 3] - 0.50) / 0.27, 0, 1)
                        * support
                        / (1 + speed + rotation * 0.3)
                    )
                    reward += (
                        5 * settled[-150:].mean()
                        + 2 * settled[-300:].mean()
                        + 6 * r["success"]
                    )
                scores[i + j] += reward
                passed[i + j] += r["success"]
    return scores / len(seeds), passed / len(seeds)


def run(args):
    checkpoint = json.loads(CHECKPOINT.read_bytes())
    base, scale = initial_policy("balance")
    neutral = extend_policy("balance", base)
    scale = extend_policy("balance", scale, True)
    for epoch in range(args.generations):
        for task in args.tasks:
            item = checkpoint["tasks"][task]
            n = item.get("landingEpochs", 0)
            rng = np.random.default_rng(
                np.random.SeedSequence([7291, FLIPS.index(task), n])
            )
            launch = np.array(item["best"])
            incumbent = np.array(item.get("landing", neutral))
            center = np.array(
                item.get("landingMean", checkpoint["tasks"]["balance"]["best"])
            )
            std = np.array(item.get("landingStd", scale * 0.65))
            if n and n % 10 == 0:
                center = incumbent.copy()
                std = np.maximum(std, scale * 0.30)
            seeds = rng.integers(110000, 150000, size=3)
            validation = [
                151001,
                153009,
                157033,
                162051,
                167031,
                168941,
                169707,
                169912,
            ]
            values = center + rng.standard_normal((args.population, len(scale))) * std
            values[0] = incumbent
            values[1] = center
            values[2] = neutral
            fit, _ = evaluate(task, launch, values, seeds)
            elite = values[np.argsort(fit)[-max(4, len(values) // 6) :]]
            mean = 0.16 * center + 0.84 * elite.mean(axis=0)
            pool = [incumbent, elite[-1], mean]
            val, success = evaluate(task, launch, pool, validation)
            best = int(np.argmax(val))
            item.update(
                landing=pool[best].tolist(),
                landingMean=mean.tolist(),
                landingStd=np.maximum(
                    scale * 0.12, 0.78 * std + 0.22 * elite.std(axis=0)
                ).tolist(),
                landingEpochs=n + 1,
                landingEpisodes=item.get("landingEpisodes", 0)
                + len(seeds) * len(values)
                + len(pool) * len(validation),
            )
            save(CHECKPOINT, checkpoint)
            print(
                task,
                "landing",
                n + 1,
                "development",
                f"{success[best]:.0%}",
                "score",
                round(val[best], 3),
                flush=True,
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tasks", nargs="+", choices=FLIPS, default=list(FLIPS))
    parser.add_argument("--generations", type=int, default=24)
    parser.add_argument("--population", type=int, default=32)
    run(parser.parse_args())
