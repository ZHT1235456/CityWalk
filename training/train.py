"""Optimize joint target trajectories and feedback gains on the floating-base contact model."""

import argparse
import json
from pathlib import Path
import numpy as np
from motor import TASKS, Trial, initial_policy, simulate, measure, extend_policy

HERE = Path(__file__).resolve().parent
CHECKPOINT = HERE / "motor_policy.json"


def save(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf8"
    )
    temporary.replace(path)


def evaluate(
    task, population, seeds, threads, polish=False, plane_check=False, landing=None
):
    scores = np.zeros(len(population))
    passes = np.zeros(len(population))
    for seed in seeds:
        trial = Trial(task, int(seed), both_sides=plane_check)
        for i in range(0, len(population), 16):
            batch = population[i : i + 16]
            states, sensors = simulate(
                task,
                batch,
                [trial] * len(batch),
                threads,
                landings=[landing] * len(batch) if landing is not None else None,
            )
            for j, (st, se) in enumerate(zip(states, sensors)):
                score, stats = measure(task, trial, st, se, plane_check)
                if polish:
                    q = st[:, 4:8]
                    up = 1 - 2 * (q[:, 1] ** 2 + q[:, 2] ** 2)
                    grounded = se[:, trial.sensor_indices[0]].any(axis=1)
                    settled = (
                        np.clip((st[:, 3] - 0.48) / 0.30, 0, 1)
                        * np.clip((up - 0.55) / 0.42, 0, 1)
                        * grounded
                    )
                    score += 3 * settled[-100:].mean() + 4 * stats["success"]
                    if task in ("front", "side", "back"):
                        score += (
                            1.8
                            * np.exp(-abs(stats["airDegrees"] - 322) / 70)
                            * np.exp(-abs(stats["totalDegrees"] - 360) / 110)
                        )
                scores[i + j] += score
                passes[i + j] += stats["success"]
    return scores / len(seeds), passes / len(seeds)


def run(args):
    checkpoint = (
        json.loads(CHECKPOINT.read_bytes())
        if CHECKPOINT.exists() and not args.fresh
        else {"version": 1, "method": "CEM", "seed": args.seed, "tasks": {}}
    )
    if checkpoint["seed"] != args.seed:
        raise ValueError("Use --fresh with a new training seed")
    for gen in range(args.generations):
        for task in args.tasks:
            index = TASKS.index(task)
            default, scale = initial_policy(task)
            prev = checkpoint["tasks"].get(task)
            if not prev:
                prev = dict(
                    best=default.tolist(),
                    mean=default.tolist(),
                    std=scale.tolist(),
                    generation=0,
                    episodes=0,
                )
            epoch = prev["generation"]
            rng = np.random.default_rng(
                np.random.SeedSequence([args.seed, index, epoch])
            )
            dev = (
                np.random.default_rng(21000 + index)
                .integers(20000, 60000, size=4)
                .tolist()
            )
            plane_check = epoch >= 96
            if epoch == 96:
                prev.pop("validation", None)
            polish = epoch >= 60
            if polish:
                dev += list(range(65560, 65564))
                if epoch == 60:
                    for field in ("best", "mean", "std"):
                        prev[field] = extend_policy(
                            task, np.array(prev[field]), field == "std"
                        ).tolist()
                    prev.pop("validation", None)
                scale = extend_policy(task, scale, True)
            refining = epoch >= 24
            seeds = (
                [int(v) for v in rng.integers(1000, 19000, size=3)]
                if refining
                else [dev[0], int(rng.integers(1000, 19000))]
            )
            best = np.asarray(prev["best"])
            center = np.asarray(prev["mean"])
            std = np.asarray(prev["std"])
            if refining and epoch % 12 == 0:
                center = best.copy()
                std = np.maximum(
                    std, scale * (0.65 if prev.get("validationRate", 0) == 0 else 0.32)
                )
            landing = prev.get("landing")
            if "validation" not in prev or prev.get(
                "validatedLandingEpochs", 0
            ) != prev.get("landingEpochs", 0):
                initial = evaluate(
                    task, [best], dev, args.threads, polish, plane_check, landing
                )
                prev["validation"] = float(initial[0][0])
                prev["validationRate"] = float(initial[1][0])
                prev["validatedLandingEpochs"] = prev.get("landingEpochs", 0)
                prev["episodes"] += len(dev)
            noise = rng.standard_normal((args.population, len(center)))
            population = center + noise * std
            # Periodically search around the best validated policy as well as the elite mean.
            population[::4] = best + noise[::4] * np.maximum(std, 0.24 * scale)
            population[0], population[1] = best, center
            if (
                refining
                and task == "sideup"
                and epoch % 12 == 0
                and "supine" in checkpoint["tasks"]
            ):
                supine = np.asarray(checkpoint["tasks"]["supine"]["best"])
                transferred = best.copy()
                transferred[:5] = supine[:5]
                transferred[5:].reshape(4, -1)[:, :7] = supine[5:].reshape(4, 7)
                population[2:10] = transferred + noise[2:10] * scale * 0.28
            if plane_check and task == "side" and epoch % 8 == 0:
                # Frontal-plane launch without the sagittal arm swing. Mix
                # these candidates with the current elite before selection.
                seed_pose = best.copy()
                rows = seed_pose[5:].reshape(4, -1)
                rows[:, 3] = [0.14, -0.28, -0.68, -0.42]
                rows[:, 7] = [0.70, -0.82, 0.36, 0.21]
                rows[:, 8] = [0.27, -0.71, -0.44, -0.19]
                rows[:, 9] = [0.54, -0.82, 0.36, -0.12]
                population[2:14] = seed_pose + noise[2:14] * scale * 0.45
            scores, rates = evaluate(
                task, population, seeds, args.threads, polish, plane_check, landing
            )
            elite = population[
                np.argsort(scores + 1.4 * rates)[-max(4, args.population // 6) :]
            ]
            mean = 0.20 * center + 0.8 * elite.mean(axis=0)
            std = np.maximum(0.13 * scale, 0.78 * std + 0.22 * np.std(elite, axis=0))
            candidates = np.stack([elite[-1], mean, elite[-2]])
            val, hits = evaluate(
                task, candidates, dev, args.threads, polish, plane_check, landing
            )
            k = int(np.argmax(val + 1.4 * hits))
            if (
                val[k] + 1.4 * hits[k]
                > prev["validation"] + 1.4 * prev["validationRate"]
            ):
                prev.update(
                    best=candidates[k].tolist(),
                    validation=float(val[k]),
                    validationRate=float(hits[k]),
                )
            prev.update(
                mean=mean.tolist(),
                std=std.tolist(),
                generation=epoch + 1,
                episodes=prev["episodes"]
                + len(population) * len(seeds)
                + len(dev) * len(candidates),
            )
            checkpoint["tasks"][task] = prev
            save(CHECKPOINT, checkpoint)
            print(
                f"{task:7} gen {epoch + 1:3}  score {prev['validation']:.3f}  dev {prev['validationRate']:.0%}  trials {prev['episodes']}",
                flush=True,
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tasks", nargs="+", choices=TASKS, default=list(TASKS))
    parser.add_argument("--generations", type=int, default=18)
    parser.add_argument("--population", type=int, default=40)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--seed", type=int, default=4199)
    parser.add_argument("--fresh", action="store_true")
    run(parser.parse_args())
