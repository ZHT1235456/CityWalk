"""Varied physical impact conditions and measured post-impact states for recovery training."""

from copy import copy
import math
import numpy as np
import mujoco as mj
from motor import DT, Trial, joints, NEUTRAL, simulate

SITES = ("pelvis", "torso", "shoulder", "thigh")
POSTURES = ("standing", "stepping", "turning")


def capture(t, d, task="balance", source=None):
    out = copy(t)
    out.task = task
    out.initial = mj.MjData(t.model)
    state = np.empty_like(t.state)
    mj.mj_getState(t.model, d, state, mj.mjtState.mjSTATE_FULLPHYSICS)
    out.state = state if source is None else source.copy()
    out.state[0] = 0
    mj.mj_setState(t.model, out.initial, out.state, mj.mjtState.mjSTATE_FULLPHYSICS)
    out.initial.ctrl[:] = out.initial.qpos[7:]
    mj.mj_forward(t.model, out.initial)
    w, x, y, z = out.state[4:8]
    out.side_sign = -1 if task == "sideup" and 2 * (y * z + w * x) < 0 else 1
    return out


def classify(state):
    w, x, y, z = state[4:8]
    forward, left = 2 * (x * z - w * y), 2 * (y * z + w * x)
    if 1 - 2 * (x * x + y * y) > 0.62 and state[3] > 0.53:
        return "balance"
    return (
        ("prone" if forward < 0 else "supine")
        if abs(forward) >= abs(left)
        else "sideup"
    )


def impact(seed):
    rng = np.random.default_rng(seed)
    t = Trial("front", int(seed))
    d = t.initial
    t.friction = float(rng.uniform(0.48, 1.1))
    t.model.geom_friction[:, 0] = t.friction
    i = seed % 96
    sector = i % 8
    level = (i // 8) % 4
    site = (i // 32 + i % 4) % 4
    stride = (seed // 96 + i) % 3
    side = "L" if rng.uniform() < 0.5 else "R"
    links = [
        "LINK_BASE",
        "LINK_TORSO_YAW",
        "LINK_SHOULDER_ROLL_" + side,
        "LINK_KNEE_PITCH_" + side,
    ]
    body = t.model.body(links[site]).id
    t.direction = math.tau * sector / 8 + float(rng.uniform(-0.12, 0.12))
    t.push = float(rng.uniform(*[(9, 18), (18, 32), (32, 51), (51, 72)][level]))
    pose = joints(NEUTRAL) + rng.normal(0, 0.025, 24)
    if stride:
        leg = 0 if side == "L" else 6
        pose[leg] -= 0.22
        pose[leg + 3] += 0.35
        pose[leg + 4] -= 0.12
        pose[13] += 0.13
        pose[18] -= 0.13
    d.ctrl[:] = pose
    for _ in range(30):
        mj.mj_step(t.model, d)
    if stride:
        d.qvel[0] += rng.uniform(0.25, 0.72)
        d.qvel[1] += rng.uniform(-0.17, 0.17)
        if stride == 2:
            d.qvel[5] += rng.uniform(-0.7, 0.7)
    d.time = 0
    pulses = 2 if i % 5 == 2 else 1
    touched = None

    def step_contact():
        nonlocal touched
        mj.mj_step(t.model, d)
        if touched is None and (d.sensordata[t.sensor_indices[1]] > 0.5).any():
            touched = round(d.time, 3)

    for k in range(pulses):
        if k:
            for _ in range(int(rng.integers(20, 56))):
                step_contact()
        angle = t.direction + (float(rng.uniform(-1.4, 1.4)) if k else 0)
        direction = np.array(
            [math.cos(angle), math.sin(angle), rng.uniform(-0.24, 0.20)]
        )
        direction /= np.linalg.norm(direction)
        ticks = int(rng.integers(4, 14))
        force = direction * t.push * (0.65 if k else 1) / (ticks * DT)
        offset = rng.uniform([-0.08, -0.09, -0.08], [0.08, 0.09, 0.13])
        for _ in range(ticks):
            arm = d.xpos[body] + d.xmat[body].reshape(3, 3) @ offset - d.xipos[body]
            d.xfrc_applied[body, :3] = force
            d.xfrc_applied[body, 3:] = np.cross(arm, force)
            step_contact()
        d.xfrc_applied[:] = 0
    t.impact = dict(
        sector=int(sector),
        site=SITES[site],
        initial=POSTURES[stride],
        level=int(level),
        pulses=pulses,
        impulse=round(t.push, 2),
        direction=round(t.direction, 3),
        elapsed=round(d.time, 3),
        firstContact=touched,
    )
    return capture(t, d)


def fallen_start(t, balance):
    states, readings = simulate("balance", [balance], [t], threads=1)
    st, se = states[0], readings[0]
    up = 1 - 2 * np.sum(st[:, 5:7] ** 2, axis=1)
    body = se[:, t.sensor_indices[1]].max(1) > 0.5
    down = body & (up < 0.66) & (st[:, 3] < 0.58)
    calm = (
        down
        & (np.linalg.norm(st[:, 32:35], axis=1) < 0.75)
        & (np.linalg.norm(st[:, 35:38], axis=1) < 3.4)
    )
    indices = np.flatnonzero(calm)
    if not len(indices):
        indices = np.flatnonzero(down)
    if not len(indices):
        return None
    i = min(int(indices[0]) + 6, len(st) - 1)
    task = classify(st[i])
    if task == "balance":
        return None
    return capture(t, t.initial, task, st[i])


def collect(start, per_task, balance):
    bags = {key: [] for key in ("balance", "supine", "prone", "sideup")}
    for offset in range(1800):
        t = impact(start + offset)
        if len(bags["balance"]) < max(96, per_task):
            bags["balance"].append(t)
        fall = fallen_start(t, balance)
        if fall and len(bags[fall.task]) < per_task:
            bags[fall.task].append(fall)
        if all(len(v) >= per_task for v in bags.values()):
            break
    if any(len(v) < per_task for v in bags.values()):
        raise RuntimeError({k: len(v) for k, v in bags.items()})
    return bags


def training_sets(checkpoint):
    balance = checkpoint["balance"]["best"]
    train = collect(310080, 44, balance)
    dev = collect(410016, 16, balance)
    # Balance validation spans all eight azimuths and all four impulse bands.
    dev["balance"] = dev["balance"][:: max(1, len(dev["balance"]) // 18)][:18]
    print("impact starts", {k: (len(train[k]), len(dev[k])) for k in train}, flush=True)
    return train, dev
