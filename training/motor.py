"""Actuated, free-base MuJoCo trials. Units are metres, seconds, radians and newtons."""

from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
import math

import mujoco as mj
from mujoco import rollout
import numpy as np

MODEL = Path(__file__).with_name("walker.xml")
DT = 0.004
NEUTRAL = np.array([-0.19, 0.39, -0.20, 0.08, -0.48, 0.19, 0.0])
# hip pitch, knee, ankle pitch, shoulder pitch, elbow, shoulder spread, hip spread.
# The side somersault also varies left/right leg extension, hip roll and arm roll.
SEEDS = {
    "prone": (
        [0.34, 0.35, 0.40, 0.44, 0.50],
        [
            [-0.28, 0.95, 0.1, -0.82, -1.72, 0.33, 0.15],
            [-1.63, 2.05, -0.53, -1.23, -0.26, 0.36, 0.13],
            [-1.52, 2.22, -0.65, -0.53, -0.23, 0.27, 0.06],
            [-0.86, 1.30, -0.52, -0.82, -0.39, 0.20, 0.03],
        ],
    ),
    "supine": (
        [0.34, 0.32, 0.34, 0.43, 0.48],
        [
            [-1.42, 2.14, -0.38, 0.93, -0.58, 0.38, 0.13],
            [-2.10, 2.24, -0.64, 1.36, -0.32, 0.32, 0.06],
            [-1.19, 2.01, -0.68, -1.26, -0.38, 0.23, 0.05],
            [-0.79, 1.23, -0.50, -0.84, -0.39, 0.20, 0.03],
        ],
    ),
    "sideup": (
        [0.34, 0.36, 0.43, 0.46, 0.50],
        [
            [-1.33, 2.06, -0.50, -0.68, -1.19, 0.42, 0.12, 0.10, -0.21, 0.31],
            [-1.73, 2.21, -0.61, -0.92, -0.43, 0.40, 0.19, 0.25, -0.32, 0.22],
            [-1.28, 1.99, -0.63, -0.65, -0.28, 0.26, 0.13, 0.18, -0.14, -0.14],
            [-0.64, 1.02, -0.39, -0.72, -0.42, 0.26, 0.06, 0.07, -0.09, 0.13],
        ],
    ),
    "front": (
        [0.40, 0.16, 0.12, 0.22, 0.20],
        [
            [-1.52, 2.18, -0.66, 0.84, -0.38, 0.18, 0.05],
            [-1.18, 0.12, 0.62, -1.28, -0.29, 0.22, 0.07],
            [-2.28, 2.32, -0.40, -1.75, -1.79, 0.16, 0.08],
            [-2.11, 2.25, -0.51, -1.21, -1.73, 0.19, 0.07],
        ],
    ),
    "back": (
        [0.42, 0.17, 0.12, 0.23, 0.20],
        [
            [-1.36, 2.14, -0.65, 1.55, -0.47, 0.19, 0.06],
            [0.65, 0.09, 0.59, -2.65, -0.24, 0.21, 0.06],
            [-2.15, 2.30, -0.34, -1.41, -1.92, 0.18, 0.09],
            [-1.89, 2.24, -0.43, -0.65, -1.65, 0.20, 0.06],
        ],
    ),
    "side": (
        [0.40, 0.14, 0.13, 0.23, 0.20],
        [
            [-1.28, 2.03, -0.60, 0.78, -0.47, 0.65, 0.16, 0.37, 0.35, -0.54],
            [0.13, 0.24, 0.51, -1.86, -0.33, 1.02, 0.21, 0.82, -0.73, 1.03],
            [-1.91, 2.26, -0.46, -1.20, -1.69, 0.33, 0.19, 0.38, -0.37, 0.42],
            [-1.75, 2.10, -0.51, -0.77, -1.46, 0.27, 0.19, 0.25, -0.26, 0.22],
        ],
    ),
}
FLIPS = ("front", "side", "back")
TASKS = ("balance", "prone", "supine", "sideup", *FLIPS)
GAINS = np.array([0.50, 0.12, 0.48, 0.10, 0.26, 0.23])


def joints(p):
    p = np.asarray(p)
    q = np.zeros((*p.shape[:-1], 24))
    hp, k, ank, arm, elbow, spread, hr = np.moveaxis(p[..., :7], -1, 0)
    ldiff, roll, armroll = (
        np.moveaxis(p[..., 7:10], -1, 0) if p.shape[-1] >= 10 else (0, 0, 0)
    )
    arm_pitch, waist, arm_bend = (
        np.moveaxis(p[..., 10:13], -1, 0) if p.shape[-1] == 13 else (0, 0, 0)
    )
    q[..., 12] = waist
    for i, j, s in ((0, 13, 1), (6, 18, -1)):
        q[..., i] = hp - 0.45 * s * ldiff
        q[..., i + 1] = s * hr + roll
        q[..., i + 2] = s * 0.235 * q[..., i]
        q[..., i + 3] = k + s * ldiff
        q[..., i + 4] = ank - 0.18 * s * ldiff
        q[..., i + 5] = -s * 0.55 * hr - 0.28 * roll
        q[..., j] = arm + s * arm_pitch
        q[..., j + 1] = s * spread + armroll
        q[..., j + 3] = elbow + s * arm_bend
    return q


def initial_policy(task):
    if task == "balance":
        return np.r_[NEUTRAL, GAINS], np.array(
            [
                0.16,
                0.23,
                0.12,
                0.24,
                0.22,
                0.12,
                0.085,
                0.38,
                0.12,
                0.35,
                0.10,
                0.25,
                0.22,
            ]
        )
    timing, rows = SEEDS[task]
    spread = np.array(
        [0.48, 0.46, 0.24, 0.72, 0.39, 0.28, 0.15]
        + ([0.42, 0.37, 0.48] if len(rows[0]) == 10 else [])
    )
    return np.r_[np.zeros(len(timing)), np.ravel(rows)], np.r_[
        np.full(len(timing), 0.2), np.tile(spread, len(rows))
    ]


def quat_axis(axis, angle):
    q = np.zeros(4)
    q[0] = math.cos(angle / 2)
    q[axis + 1] = math.sin(angle / 2)
    return q


def extend_policy(task, values, scales=False):
    if task == "balance":
        return np.r_[
            values, [1.8, 0.8, 0.55, 0.5, 0.75, 0.65] if scales else np.zeros(6)
        ]
    if task in ("sideup", "side"):
        extra = np.tile([0.70, 0.66, 0.43] if scales else [0.0, 0.0, 0.0], (4, 1))
        return np.r_[
            values[:5], np.column_stack((values[5:].reshape(4, 10), extra)).ravel()
        ]
    return np.asarray(values)


@dataclass
class Trial:
    task: str
    seed: int
    both_sides: bool = False

    def __post_init__(self):
        rng = np.random.default_rng(self.seed)
        self.friction = float(rng.uniform(0.70, 1.00))
        self.push = float(rng.uniform(5.0, 15.0)) if self.task == "balance" else 0.0
        self.direction = float(rng.uniform(-math.pi, math.pi))
        self.tilt = float(
            rng.uniform(-0.085, 0.085)
            if self.task in ("prone", "supine", "sideup")
            else rng.uniform(-0.021, 0.021)
        )
        self.model = mj.MjModel.from_xml_string(MODEL.read_text(encoding="utf8"))
        self.model.geom_friction[:, 0] = self.friction
        self.initial = mj.MjData(self.model)
        d = self.initial
        q = joints(NEUTRAL)
        q += rng.normal(0, 0.008, 24)
        d.qpos[7:] = q
        d.ctrl[:] = q
        self.side_sign = (
            -1 if self.task == "sideup" and self.both_sides and self.seed % 2 else 1
        )
        fallen = self.task in ("prone", "supine", "sideup")
        if fallen:
            axis = 0 if self.task == "sideup" else 1
            angle = (-1 if self.task == "supine" else 1) * math.pi / 2 + self.tilt
        else:
            axis, angle = 1, self.tilt
        d.qpos[3:7] = quat_axis(axis, angle * self.side_sign)
        mj.mj_forward(self.model, d)
        distances = [c.dist for c in d.contact if 0 in (c.geom1, c.geom2)]
        d.qpos[2] += 0.001 - min(distances)
        mj.mj_forward(self.model, d)
        # Settle on the floor before the trial, including body contact for get-up.
        for _ in range(65):
            mj.mj_step(self.model, d)
        d.time = 0
        if self.push:
            torso = self.model.body("LINK_TORSO_YAW").id
            jac = np.zeros((3, self.model.nv))
            mj.mj_jac(self.model, d, jac, None, d.xpos[torso] + [0, 0, 0.17], torso)
            mass = np.empty((self.model.nv, self.model.nv))
            mj.mj_fullM(self.model, d, mass)
            impulse = self.push * np.array(
                [math.cos(self.direction), math.sin(self.direction), 0]
            )
            d.qvel[:] += np.linalg.solve(mass, jac.T @ impulse)
        self.state = np.zeros(
            mj.mj_stateSize(self.model, mj.mjtState.mjSTATE_FULLPHYSICS)
        )
        mj.mj_getState(self.model, d, self.state, mj.mjtState.mjSTATE_FULLPHYSICS)

    @cached_property
    def sensor_indices(self):
        m = self.model
        foot = [int(m.sensor("foot" + s).adr[0]) for s in "LR"]
        other = [
            int(m.sensor_adr[i])
            for i in range(m.nsensor)
            if m.sensor(i).name.startswith("ground_")
        ]
        return foot, other


def trajectory(task, params):
    if task == "balance":
        return np.tile(joints(params[:7]), (400, 1)), params[7:], 0
    base, rows = SEEDS[task]
    width = (len(params) - len(base)) // len(rows)
    n = len(base)
    durations = np.array(base) * np.exp(np.clip(params[:n], -0.65, 0.65))
    keys = np.array(
        [
            np.r_[NEUTRAL, np.zeros(width - 7)],
            *params[n:].reshape(-1, width),
            np.r_[NEUTRAL, np.zeros(width - 7)],
        ]
    )
    times = np.r_[0, np.cumsum(durations)]
    horizon = 2.20 if task in FLIPS else 4.05
    t = np.arange(round(horizon / DT)) * DT
    i = np.clip(np.searchsorted(times, t, side="right") - 1, 0, n - 1)
    u = np.clip((t - times[i]) / durations[i], 0, 1)
    u = u * u * (3 - 2 * u)
    return (
        joints(keys[i] + u[:, None] * (keys[i + 1] - keys[i])),
        GAINS,
        round(times[-1] / DT),
    )


def simulate(task, params, trials, threads=4, landings=None):
    models = [t.model for t in trials]
    model = models[0]
    plans = [trajectory(task, p) for p in params]
    targets = np.array([p[0] for p in plans])
    for k, trial in enumerate(trials):
        if trial.side_sign < 0:
            order = [
                6,
                7,
                8,
                9,
                10,
                11,
                0,
                1,
                2,
                3,
                4,
                5,
                12,
                18,
                19,
                20,
                21,
                22,
                13,
                14,
                15,
                16,
                17,
                23,
            ]
            signs = [1, -1, -1, 1, 1, -1] * 2 + [-1] + [1, -1, -1, 1, -1] * 2 + [-1]
            targets[k] = targets[k][:, order] * np.array(signs)
    gains = np.array([p[1] for p in plans])
    start = np.array([p[2] for p in plans])
    if landings is not None:
        # Preserve the launch trajectory, then observe the landing through 3.0 s.
        remaining = round(3.0 / DT) - targets.shape[1]
        targets = np.concatenate(
            (targets, np.repeat(targets[:, -1:], remaining, axis=1)), axis=1
        )
        reference = np.asarray(landings)
        final_pose = joints(reference[:, :7]) - joints(NEUTRAL)
        landed_at = np.full(len(trials), -1)
        initial_gains = np.column_stack((gains, np.zeros((len(trials), 6))))
    n, steps, _ = targets.shape
    batch_state = np.stack([t.state for t in trials])
    states = np.empty((n, steps, batch_state.shape[-1]))
    sensors = np.empty((n, steps, model.nsensordata))
    workers = [mj.MjData(model) for _ in range(min(threads, n))]
    limits = model.actuator_ctrlrange
    # Native joint servos run at 250 Hz. Close the trunk/ankle balance loop
    # at 25 Hz once the commanded stand-up / landing sequence has finished.
    i = 0
    while i < steps:
        next_i = min(steps, max(i + 10, int(start.min())) if i == 0 else i + 10)
        wanted = targets[:, i:next_i].copy()
        if landings is not None:
            contact = (
                sensors[:, i - 1, trials[0].sensor_indices[0]].any(axis=1)
                if i
                else np.zeros(n, dtype=bool)
            )
            landed_at = np.where((landed_at < 0) & (i >= start) & contact, i, landed_at)
            ramp = (
                0.20 * np.exp(np.clip(reference[:, 19], -2.2, 0.7))
                if reference.shape[1] > 19
                else 0.20
            )
            weight = np.where(
                landed_at < 0, 0, np.clip((i - landed_at + 5) * DT / ramp, 0, 1)
            )
            wanted += weight[:, None, None] * final_pose[:, None, :]
            gains = initial_gains + weight[:, None] * (
                reference[:, 7:19] - initial_gains
            )
            if reference.shape[1] > 19:
                wx, wy, wz = batch_state[:, 35:38].T
                twist = np.clip(reference[:, 20] * wz, -0.85, 0.85) * weight
                arm = np.clip(reference[:, 22] * wz, -0.8, 0.8) * weight
                bend = (
                    np.clip(-reference[:, 23] * batch_state[:, 34], -0.4, 0.65) * weight
                )
                pitch = np.clip(reference[:, 24] * wy, -0.60, 0.60) * weight
                roll = np.clip(reference[:, 25] * wx, -0.42, 0.42) * weight
                wanted[:, :, 12] += (
                    np.clip(reference[:, 21] * wz, -0.8, 0.8) * weight
                )[:, None]
                for leg, shoulder, sign in ((0, 13, 1), (6, 18, -1)):
                    wanted[:, :, leg + 2] += twist[:, None]
                    wanted[:, :, leg + 3] += bend[:, None]
                    wanted[:, :, leg] += (pitch - 0.46 * bend)[:, None]
                    wanted[:, :, leg + 1] += roll[:, None]
                    wanted[:, :, leg + 4] -= (0.33 * bend)[:, None]
                    wanted[:, :, shoulder] += (sign * arm)[:, None]
        w, x, y, z = batch_state[:, 4:8].T
        roll = np.arctan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
        pitch = np.arcsin(np.clip(2 * (w * y - z * x), -1, 1))
        enable = (i >= start) & (1 - 2 * (x * x + y * y) > 0.68)
        gx, gy = batch_state[:, 35:37].T
        pc = np.clip(gains[:, 0] * pitch + gains[:, 1] * gy, -0.49, 0.49) * enable
        rc = np.clip(gains[:, 2] * roll + gains[:, 3] * gx, -0.26, 0.26) * enable
        for leg in (0, 6):
            wanted[:, :, leg + 4] += pc[:, None]
            wanted[:, :, leg + 5] += rc[:, None]
            wanted[:, :, leg] -= (pc * gains[:, 4])[:, None]
            wanted[:, :, leg + 1] -= (rc * gains[:, 5])[:, None]
        if gains.shape[1] > 6:
            observed = (
                sensors[:, i - 1]
                if i
                else np.stack([t.initial.sensordata for t in trials])
            )
            com, lf, rf = observed[:, -9:-6], observed[:, -6:-3], observed[:, -3:]
            ex, ey = (com[:, :2] - (lf[:, :2] + rf[:, :2]) * 0.5).T
            vx, vy = batch_state[:, 32:34].T
            yaw = np.arctan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
            c, s = np.cos(yaw), np.sin(yaw)
            ex, ey = c * ex + s * ey, -s * ex + c * ey
            vx, vy = c * vx + s * vy, -s * vx + c * vy
            ax = np.clip(gains[:, 6] * (ex - 0.022) + gains[:, 7] * vx, -0.60, 0.60)
            ay = np.clip(-gains[:, 6] * ey - gains[:, 7] * vy, -0.35, 0.35)
            squat = np.clip(gains[:, 9] * np.hypot(vx, vy), 0, 0.6)
            capture_x, capture_y = ex + 0.27 * vx, ey + 0.27 * vy
            for leg, sign in ((0, 1), (6, -1)):
                step = np.clip(
                    np.maximum(abs(capture_x) - 0.10, abs(capture_y) - 0.09) * 5, 0, 0.9
                ) * (sign * capture_y >= 0)
                knee = squat + step * gains[:, 10]
                wanted[:, :, leg + 4] += (ax - 0.32 * squat)[:, None]
                wanted[:, :, leg + 5] += ay[:, None]
                wanted[:, :, leg] += (
                    -gains[:, 8] * vx - 0.48 * knee - gains[:, 11] * step * capture_x
                )[:, None]
                wanted[:, :, leg + 1] += (
                    gains[:, 8] * vy + gains[:, 11] * step * capture_y
                )[:, None]
                wanted[:, :, leg + 3] += knee[:, None]
        st, sens = rollout.rollout(
            models,
            workers,
            batch_state,
            np.clip(wanted, limits[:, 0], limits[:, 1]),
            persistent_pool=True,
        )
        states[:, i:next_i] = st
        sensors[:, i:next_i] = sens
        batch_state = st[:, -1].copy()
        i = next_i
    return states, sensors


def measure(task, trial, states, sensors, plane_check=True):
    if (
        not np.isfinite(states).all()
        or not np.isfinite(sensors).all()
        or not np.allclose(np.diff(states[:, 0]), DT, rtol=0, atol=1e-7)
    ):
        return -1e4, dict(
            success=False,
            stableAt=None,
            solverFailure=True,
            airDegrees=0.0,
            totalDegrees=0.0,
        )
    quat = states[:, 4:8]
    w, x, y, z = quat.T
    vertical = 1 - 2 * (x * x + y * y)
    height = states[:, 3]
    feet, others = trial.sensor_indices
    foot = sensors[:, feet].max(axis=1) > 0.5
    body = sensors[:, others].max(axis=1) > 0.5
    stable = (
        (vertical > 0.92)
        & (height > 0.64)
        & foot
        & ~body
        & (np.linalg.norm(states[:, 32:35], axis=1) < 0.42)
        & (np.linalg.norm(states[:, 35:38], axis=1) < 1.15)
    )
    hold = round(0.40 / DT)
    success = bool(stable[-hold:].all())
    tail = np.minimum(height / 0.76, 1) * np.clip(vertical, 0, 1)
    smooth = float(np.mean(tail[-hold:])) + 0.45 * stable[-hold:].mean()
    good = np.flatnonzero(~stable)
    recovered = (int(good[-1]) + 1) * DT if good.size else 0
    stats = {
        "success": success,
        "stableAt": round(recovered, 3) if success else None,
        "finalHeight": round(float(height[-1]), 3),
        "finalUpright": round(float(vertical[-1]), 3),
    }
    if task not in FLIPS:
        if task == "balance":
            success = bool(success and not body.any())
        score = (
            2.4 * smooth
            + 1.6 * tail.mean()
            + 1.5 * stable.mean()
            + 0.7 * success
            - 0.18 * np.clip(np.linalg.norm(states[-1, 32:35]), 0, 3)
        )
        if task != "balance":
            score += (
                1.7 * np.max(tail) + 0.65 * np.max(height) + 0.55 * np.max(vertical)
            )
        stats.update(success=success, stableAt=round(recovered, 3) if success else None)
        return float(score), stats
    # Count the signed winding of the pelvis up-vector in the requested plane.
    # A sideways tumble that twists about a different axis must not pass.
    ux, uy = 2 * (x * z + w * y), 2 * (y * z - w * x)
    cross_axis = ux if task == "side" else uy
    if plane_check:
        across = -uy if task == "side" else ux * (-1 if task == "back" else 1)
        spin = np.unwrap(np.arctan2(across, vertical))
        spin = spin - spin[0]
    else:
        # During the first curriculum stage, reward rotation about the desired axis.
        a, b = quat[:-1], quat[1:]
        direction = np.sign(np.sum(a * b, axis=1))
        delta = (
            -b[:, 0, None] * a[:, 1:]
            + a[:, 0, None] * b[:, 1:]
            + np.cross(a[:, 1:], b[:, 1:])
        )
        axis = 0 if task == "side" else 1
        signed = 2 * delta[:, axis] * direction * (-1 if task == "back" else 1)
        spin = np.r_[0, np.cumsum(signed)]
    air = ~(foot | body)
    changes = np.diff(np.r_[False, air, False].astype(int))
    flights = list(zip(np.flatnonzero(changes == 1), np.flatnonzero(changes == -1)))
    flights = [(i, j) for i, j in flights if j - i >= 10]
    if flights:
        launch, land = max(flights, key=lambda ij: spin[ij[1] - 1] - spin[ij[0]])
        airspin = float(spin[land - 1] - spin[launch])
        flight = (land - launch) * DT
        inverted = bool(vertical[launch:land].min() < -0.65)
        airborne_height = float(height[launch:land].max())
        feet_first = bool(land < len(air) and foot[land] and not body[land])
    else:
        launch = land = 0
        airspin = flight = 0.0
        inverted = feet_first = False
        airborne_height = 0.0
    if flights:
        orthogonal = cross_axis[launch:land]
        plane_rms = float(np.sqrt(np.mean(orthogonal**2)))
        projection = float(np.sqrt(max(0.0, 1 - np.max(orthogonal**2))))
    else:
        plane_rms, projection = 1.0, 0.0
    total = float(spin[-1])
    progress = np.clip(airspin / (2 * math.pi), 0, 1.05)
    landing = math.exp(-0.6 * abs(total - 2 * math.pi)) * max(0, smooth)
    clean = not body.any()
    success = bool(
        success
        and clean
        and (not plane_check or (plane_rms <= 0.55 and projection >= 0.40))
        and feet_first
        and inverted
        and flight >= 0.16
        and airspin > 1.4 * math.pi
        and abs(total - 2 * math.pi) < 0.60
    )
    score = (
        6.0 * progress
        + 1.4 * np.clip(total / (2 * math.pi), 0, 1)
        + 1.8 * landing
        + 0.75 * min(flight, 0.85)
        + 0.5 * min(airborne_height, 1.8)
        + 0.6 * inverted
        + progress * (0.8 * clean + 0.5 * feet_first)
        + 3 * success
    )
    if plane_check:
        score += progress * (
            2.2 * projection + 2.0 * (1 - plane_rms) - 2.0 * max(0, 0.75 - projection)
        )
    stats.update(
        success=success,
        touchdown=round((land + 1) * DT, 3) if feet_first else None,
        landingLag=round(max(0.0, recovered - (land + 1) * DT), 3) if success else None,
        fast=bool(success and recovered - (land + 1) * DT <= 0.25),
        planeRms=round(plane_rms, 3),
        minProjection=round(projection, 3),
        flight=round(flight, 3),
        airDegrees=round(math.degrees(airspin), 1),
        totalDegrees=round(math.degrees(total), 1),
        inverted=inverted,
        feetFirst=feet_first,
        bodyHit=not clean,
        stableAt=round(recovered, 3) if success else None,
    )
    return float(score), stats
