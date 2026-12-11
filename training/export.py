"""Freeze a trained policy, compare it to its untrained seed and export disjoint test conditions."""

import argparse
import hashlib
import json
from statistics import median
import shutil

import mujoco
import numpy as np

from motor import (
    DT,
    FLIPS,
    GAINS,
    NEUTRAL,
    SEEDS,
    TASKS,
    Trial,
    initial_policy,
    measure,
    simulate,
)
from motor import extend_policy
from train import CHECKPOINT, HERE, save

DEST = HERE.parent / "public/assets/motor"


def run(count, preview=False):
    checkpoint = json.loads(CHECKPOINT.read_bytes())
    package = dict(
        version=1,
        physics=mujoco.__version__,
        dt=DT,
        neutral=NEUTRAL.tolist(),
        gains=GAINS.tolist(),
        tasks={},
    )
    for task in TASKS:
        result = checkpoint["tasks"][task]
        params = np.array(result["best"])
        prior, scale = initial_policy(task)
        if len(params) != len(prior):
            scale = extend_policy(task, scale, True)
        test = []
        before = []
        after = []
        landing = result.get("landing")
        neutral_landing = (
            extend_policy("balance", initial_policy("balance")[0]).tolist()
            if landing
            else None
        )
        for i in range(count):
            # Fixed before training. No holdout outcome is used for optimizer selection.
            t = Trial(task, (811000 if preview else 890000) + i, both_sides=True)
            for policy, sink, landing_target in (
                (prior, before, neutral_landing),
                (params, after, landing),
            ):
                st, se = simulate(
                    task,
                    [policy],
                    [t],
                    landings=[landing_target] if landing_target else None,
                )
                sink.append(measure(task, t, st[0], se[0])[1])
            test.append(condition(t))
        passed = [a for a in after if a["success"]]
        report = dict(
            total=count,
            baseline=sum(a["success"] for a in before),
            passed=len(passed),
            medianSeconds=median(a["stableAt"] for a in passed) if passed else None,
            firstPass=next((i for i, a in enumerate(after) if a["success"]), None),
        )
        training = [
            condition(Trial(task, 601000 + i, both_sides=True)) for i in range(12)
        ]
        validation = [
            condition(Trial(task, 702000 + i, both_sides=True)) for i in range(6)
        ]
        timing, rows = SEEDS.get(task, ([], []))
        package["tasks"][task] = dict(
            params=params.tolist(),
            landing=landing,
            scale=scale.tolist(),
            timing=timing,
            width=(len(params) - len(timing)) // len(rows) if rows else 7,
            steps=750
            if landing
            else 400
            if task == "balance"
            else round((2.20 if task in FLIPS else 4.05) / DT),
            epochs=result["generation"],
            landingEpochs=result.get("landingEpochs", 0),
            episodes=result["episodes"] + result.get("landingEpisodes", 0),
            report=report,
            train=training,
            validation=validation,
            test=test,
            results=after,
        )
        print(task, result["episodes"], report, flush=True)
    t = Trial("balance", 890000)
    feet, others = t.sensor_indices
    package.update(
        feet=feet,
        others=others,
        joints=[t.model.actuator(i).name for i in range(t.model.nu)],
        limits=t.model.actuator_ctrlrange.tolist(),
    )
    package["revision"] = hashlib.sha256(
        (HERE / "walker.xml").read_bytes()
        + json.dumps(
            [(v["params"], v["landing"]) for v in package["tasks"].values()]
        ).encode()
    ).hexdigest()[:16]
    save(DEST / "policies.json", package)
    shutil.copyfile(HERE / "walker.xml", DEST / "walker.xml")


def condition(t):
    return dict(
        seed=t.seed,
        friction=t.friction,
        push=t.push,
        direction=t.direction,
        tilt=t.tilt,
        sideSign=t.side_sign,
        state=t.state.tolist(),
        support=t.initial.sensordata[-9:].tolist(),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--count", type=int, default=40)
    parser.add_argument("--preview", action="store_true")
    args = parser.parse_args()
    run(args.count, args.preview)
