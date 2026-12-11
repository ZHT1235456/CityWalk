"""Robot gait in URDF coordinates. Positive X is forward and Z is up."""

import math
from typing import Protocol

from .walking import SOLE_PROFILE, Footsteps, mix, sample, smooth
from .world import clamp


class MotionAdapter(Protocol):
    def pose(
        self, model, world, scene, station, offset, phase, stride, yaw, action, speed
    ): ...


def rotate_y(x, z, angle):
    return x * math.cos(angle) + z * math.sin(angle), -x * math.sin(
        angle
    ) + z * math.cos(angle)


def leg_ik(x, down, grade, crouch=0.0):
    # Robot links projected onto the sagittal plane from J00/J06 to the sole frame.
    upper, lower = 0.336, 0.364
    ankle_x = x + 0.019
    ankle_z = max(0.31, down - 0.061 - 0.061 - crouch)
    distance = clamp(
        math.hypot(ankle_x, ankle_z), abs(upper - lower) + 0.001, upper + lower - 0.001
    )
    knee = math.acos(
        clamp((distance**2 - upper**2 - lower**2) / (2 * upper * lower), -1.0, 1.0)
    )
    hip = -(
        math.atan2(ankle_x, ankle_z)
        + math.acos(
            clamp(
                (upper**2 + distance**2 - lower**2) / (2 * upper * distance), -1.0, 1.0
            )
        )
    )
    return hip / 0.96593, knee, clamp(-hip - knee - grade, -0.68, 0.72)


def sole_fk(joints, model, side):
    # Walk backwards through the official URDF chain, rotating about each native axis.
    chain = model["legs"][side]
    p = [0.0, 0.0, 0.0]
    for j in reversed(chain):
        angle = joints.get(j["name"], 0.0)
        ax, ay, az = j["axis"]
        x, y, z = p
        c, s = math.cos(angle), math.sin(angle)
        dot = ax * x + ay * y + az * z
        p = [
            x * c + (ay * z - az * y) * s + ax * dot * (1 - c) + j["xyz"][0],
            y * c + (az * x - ax * z) * s + ay * dot * (1 - c) + j["xyz"][1],
            z * c + (ax * y - ay * x) * s + az * dot * (1 - c) + j["xyz"][2],
        ]
    return p


IDENTITY = ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def transform(basis, v):
    a, b, c = basis
    x, y, z = v
    return (
        a[0] * x + b[0] * y + c[0] * z,
        a[1] * x + b[1] * y + c[1] * z,
        a[2] * x + b[2] * y + c[2] * z,
    )


def inverse(basis, v):
    return (dot(basis[0], v), dot(basis[1], v), dot(basis[2], v))


def rotate(basis, axis, angle):
    c, s = math.cos(angle), math.sin(angle)
    x, y, z = axis
    if x == 1.0:
        return (basis[0], transform(basis, (0, c, s)), transform(basis, (0, -s, c)))
    if y == 1.0:
        return (transform(basis, (c, 0, -s)), basis[1], transform(basis, (s, 0, c)))
    if z == 1.0:
        return (transform(basis, (c, s, 0)), transform(basis, (-s, c, 0)), basis[2])
    d = 1.0 - c
    return (
        transform(basis, (c + x * x * d, y * x * d + z * s, z * x * d - y * s)),
        transform(basis, (x * y * d - z * s, c + y * y * d, z * y * d + x * s)),
        transform(basis, (x * z * d + y * s, y * z * d - x * s, c + z * z * d)),
    )


def body_basis(roll, pitch, yaw):
    return rotate(
        rotate(rotate(IDENTITY, (0, 0, 1), yaw), (1, 0, 0), roll), (0, 1, 0), pitch
    )


def foot_basis(roll, pitch, yaw):
    return rotate(
        rotate(rotate(IDENTITY, (0, 0, 1), yaw), (0, 1, 0), pitch), (1, 0, 0), roll
    )


def leg_chain(chain, angles):
    # All leg joint origins in the robot manifest have identity rotation.
    position, basis = (0.0, 0.0, 0.0), IDENTITY
    axes = []
    for j, angle in zip(chain, angles):
        position = add(position, transform(basis, j["xyz"]))
        axis = j["axis"]
        axes.append((position, transform(basis, axis)))
        basis = rotate(basis, axis, angle)
    return add(position, transform(basis, chain[-1]["xyz"])), basis, axes


def solve(matrix, rhs):
    # The damped normal matrix is symmetric positive definite (six joints).
    n = len(rhs)
    for k in range(n):
        pivot = matrix[k]
        for i in range(k + 1, n):
            row = matrix[i]
            m = row[k] / pivot[k]
            for j in range(k + 1, n):
                row[j] -= m * pivot[j]
            rhs[i] -= m * rhs[k]
    for i in reversed(range(n)):
        row = matrix[i]
        rhs[i] = (rhs[i] - sum(row[j] * rhs[j] for j in range(i + 1, n))) / row[i]
    return rhs


def solve_leg(chain, target, orient, side):
    lat = 0.124 if side == "L" else -0.124
    pitch = math.atan2(-orient[0][2], math.hypot(*orient[0][:2]))
    heading = math.atan2(orient[0][1], orient[0][0])
    roll = math.atan2(orient[1][2], orient[2][2])
    hip, knee, ankle = leg_ik(target[0], -target[2], -pitch)
    hip_roll = (target[1] - lat) / 0.65
    angles = [
        hip,
        hip_roll,
        heading - hip * chain[0]["axis"][2],
        knee,
        ankle,
        roll - hip_roll,
    ]
    limits = [j["limits"] for j in chain[:6]]
    limits[3] = (0.012, limits[3][1])
    angles = [clamp(v, *lim) for v, lim in zip(angles, limits)]
    for iteration in range(8):
        sole, basis, axes = leg_chain(chain, angles)
        error = sub(target, sole)
        twists = [cross(a, b) for a, b in zip(basis, orient)]
        twist = tuple(0.5 * sum(v[i] for v in twists) for i in range(3))
        if dot(error, error) < 1.5e-8 and dot(twist, twist) < 2.5e-5:
            break
        # If a requested rocker reaches an ankle stop, keep the foot planted first.
        weight = 0.18 if iteration < 4 else 0.035
        weight2 = weight * weight
        columns = [cross(axis, sub(sole, origin)) for origin, axis in axes]
        rotation = [ax for _, ax in axes]
        matrix = [
            [
                dot(a, b) + weight2 * dot(rotation[i], rotation[j])
                for j, b in enumerate(columns)
            ]
            for i, a in enumerate(columns)
        ]
        rhs = [
            dot(a, error) + weight2 * dot(rotation[i], twist)
            for i, a in enumerate(columns)
        ]
        for i in range(6):
            matrix[i][i] += 0.00006
        delta = solve([row[:] for row in matrix], rhs[:])
        locked = [
            i
            for i, (v, (lo, hi), change) in enumerate(zip(angles, limits, delta))
            if (v <= lo + 0.00001 and change < 0) or (v >= hi - 0.00001 and change > 0)
        ]
        if locked:
            for i in locked:
                for j in range(6):
                    matrix[i][j] = matrix[j][i] = 0.0
                matrix[i][i], rhs[i] = 1.0, 0.0
            delta = solve(matrix, rhs)
        scale = min(1.0, 0.36 / max(0.001, max(map(abs, delta))))
        score = dot(error, error) + weight2 * dot(twist, twist)
        for _ in range(4):
            trial = [
                clamp(v + scale * change, *lim)
                for v, change, lim in zip(angles, delta, limits)
            ]
            pt, br, _ = leg_chain(chain, trial)
            dp = sub(target, pt)
            dw = tuple(
                0.5 * sum(v) for v in zip(*(cross(a, b) for a, b in zip(br, orient)))
            )
            if dot(dp, dp) + weight2 * dot(dw, dw) <= score:
                angles = trial
                break
            scale *= 0.5
    sole, basis, _ = leg_chain(chain, angles)
    if math.dist(target, sole) > 0.001:
        # At an orientation limit the achievable sole position still has priority.
        for _ in range(9):
            sole, basis, axes = leg_chain(chain, angles)
            error = sub(target, sole)
            if dot(error, error) < 2.0e-8:
                break
            columns = [cross(axis, sub(sole, origin)) for origin, axis in axes]
            active = list(range(6))
            for _ in range(3):
                jac = [[columns[k][j] for k in active] for j in range(3)]
                matrix = [[sum(x * y for x, y in zip(a, b)) for b in jac] for a in jac]
                for i in range(3):
                    matrix[i][i] += 0.00018
                impulse = solve(matrix, list(error))
                delta = {k: dot(columns[k], impulse) for k in active}
                free = [
                    k
                    for k in active
                    if not (
                        angles[k] <= limits[k][0] + 0.00001
                        and delta[k] < 0
                        or angles[k] >= limits[k][1] - 0.00001
                        and delta[k] > 0
                    )
                ]
                if free == active or not free:
                    break
                active = free
            scale = min(1.0, 0.20 / max(0.001, max(map(abs, delta.values()))))
            for k, v in delta.items():
                angles[k] = clamp(angles[k] + v * scale, *limits[k])
        sole, basis, _ = leg_chain(chain, angles)
    return angles, sole, basis


def outsole_clearance(world, scene, foot, center, axes):
    # Compare the realized, joint-limited shoe against the local walking plane.
    x, y, z = center
    station = foot["landingStation"]
    on_tread = world.tread(station)
    if on_tread:
        mid, yaw = world.route.sample(station)
        lateral = -(x - mid[0]) * math.sin(yaw) + (y - mid[1]) * math.cos(yaw)
        on_tread = abs(lateral) < 2.02
    if on_tread:
        floor = world.surface(scene, station, lateral)[0][2]
        normal = (0.0, 0.0, 1.0)
    else:
        floor = world.ground(x, y) + 0.057
        radius = 0.075
        normal = (
            (world.ground(x - radius, y) - world.ground(x + radius, y)) / (2 * radius),
            (world.ground(x, y - radius) - world.ground(x, y + radius)) / (2 * radius),
            1.0,
        )
    forward, across, up = (dot(axis, normal) for axis in axes)
    lowest = min(px * forward + pz * up for px, pz in SOLE_PROFILE[foot["foot"]])
    # Both soles have a supporting half-width below 45 mm.
    return z - floor + lowest - 0.045 * abs(across)


def record_foot(foot, origin, body, sole, basis):
    center = add(origin, transform(body, sole))
    axis = transform(body, basis[0])
    contact = [v + foot["pivot"] * a for v, a in zip(center, axis)]
    foot.update(
        position=list(center),
        contactPoint=contact,
        contactError=math.dist(contact, foot["contactTarget"]),
    )


class KinematicMotion:
    name = "动捕步态 · 接触逆运动学"

    def pose(
        self, model, world, scene, station, offset, phase, stride, yaw, action, speed
    ):
        steps = Footsteps(world, scene)
        steps.fit_ground(station, offset, action)
        return self.pose_planned(
            model,
            world,
            scene,
            station,
            offset,
            phase,
            stride,
            yaw,
            action,
            speed,
            steps,
        )

    def pose_planned(
        self,
        model,
        world,
        scene,
        station,
        offset,
        phase,
        stride,
        yaw,
        action,
        speed,
        steps,
    ):
        p, route_yaw = world.surface(scene, station, offset)
        ground = [
            world.surface(scene, station + d, offset)[0][2]
            for d in (-0.22, -0.11, 0.0, 0.11, 0.22)
        ]
        floor = sum(ground) / len(ground)
        grade = clamp(math.atan2(ground[-1] - ground[0], 0.44), -0.3, 0.3)
        drive = smooth(speed / 0.48)
        normal = drive * (
            {"stairs": 0.64, "sideways": 0.24, "duck": 0.48, "step_over": 0.70}.get(
                action, 1.0
            )
        )
        duck = 0.0
        crouch = 0.235 * duck + (0.035 if action == "sideways" else 0.0)
        sway = 0.93 * normal * sample("sway", phase)
        p = [p[0] - math.sin(route_yaw) * sway, p[1] + math.cos(route_yaw) * sway, p[2]]
        roll = 0.65 * normal * sample("roll", phase) + clamp(
            0.30 * steps.cross_slope, -0.075, 0.075
        )
        pitch = (0.029 + grade * 0.18) * drive + 0.13 * duck
        hip_yaw = yaw + 0.74 * normal * sample("pelvisYaw", phase)
        body = body_basis(roll, pitch, hip_yaw)
        pelvis = floor + 0.803 + 0.82 * normal * sample("rise", phase) - crouch
        feet = [
            steps.target(side, phase, station, offset, stride, action, drive)
            for side in ("L", "R")
        ]
        soles = []
        for f in feet:
            orient = foot_basis(f["roll"], f["pitch"], f["heading"])
            soles.append(orient)
            sign = 1 if f["foot"] == "L" else -1
            # Bound the ankle-to-hip reach before IK, including the rolling sole and pelvic tilt.
            ankle = sub(
                f["target"], transform(orient, (0.017, sign * 0.00166, -0.06131))
            )
            hip = add(
                (p[0], p[1], 0.0), transform(body, (0.015, sign * 0.124, -0.0612))
            )
            h2 = (ankle[0] - hip[0]) ** 2 + (ankle[1] - hip[1]) ** 2
            pelvis = min(
                pelvis, ankle[2] - hip[2] + math.sqrt(max(0.08, 0.694**2 - h2))
            )
        origin = (p[0], p[1], pelvis)
        q = {}
        for i, (f, orient) in enumerate(zip(feet, soles)):
            side = f["foot"]
            chain = model["legs"][side]
            goal = inverse(body, sub(f["target"], origin))
            orientation = tuple(inverse(body, a) for a in orient)
            angles, sole, basis = solve_leg(chain, goal, orientation, side)
            if f["contact"] and dot(basis[2], orientation[2]) < 0.9999:
                center = add(origin, transform(body, sole))
                axes = tuple(transform(body, a) for a in basis)
                gap = outsole_clearance(world, scene, f, center, axes)
                if gap < 0:
                    goal = add(goal, inverse(body, (0.0, 0.0, 0.001 - gap)))
                    angles, sole, basis = solve_leg(chain, goal, orientation, side)
            q.update((j["name"], v) for j, v in zip(chain, angles))
            record_foot(f, origin, body, sole, basis)
            t = phase + 0.5 * i
            arm = 13 + 5 * i
            sign = 1 if i == 0 else -1
            shoulder = sample("shoulder", t)
            q[f"J{arm:02}_SHOULDER_PITCH_{side}"] = (
                mix(0.06, shoulder * 0.94, normal) - 0.16 * duck
            )
            q[f"J{arm + 1:02}_SHOULDER_ROLL_{side}"] = sign * (
                0.065 + 0.26 * normal * sample("abduction", t)
            )
            q[f"J{arm + 2:02}_SHOULDER_YAW_{side}"] = sign * (
                0.045 - 0.14 * normal * shoulder
            )
            q[f"J{arm + 3:02}_ELBOW_PITCH_{side}"] = (
                -mix(0.17, 0.79 * sample("elbow", t), normal) - 0.16 * duck
            )
            q[f"J{arm + 4:02}_ELBOW_YAW_{side}"] = sign * (
                0.06 + 0.08 * normal * shoulder
            )
        chest_yaw = yaw + 0.72 * normal * sample("chestYaw", phase)
        q["J12_WAIST_YAW"] = chest_yaw - hip_yaw
        q["J23_HEAD_YAW"] = yaw + 0.45 * normal * sample("headYaw", phase) - chest_yaw
        q = {name: clamp(value, *model["limits"][name]) for name, value in q.items()}
        return dict(
            model="walker",
            position=p,
            rotation=[roll, pitch, hip_yaw],
            trackingPosition=[
                p[0] + math.sin(route_yaw) * sway,
                p[1] - math.cos(route_yaw) * sway,
                floor + 0.80,
            ],
            baseHeight=pelvis - p[2],
            jointStates=q,
            gaitPhase=phase % 1.0,
            feet=feet,
            cadence=120.0 * speed / stride,
            com=[p[0], p[1], pelvis + 0.045],
            motionError=sum(math.dist(f["target"], f["position"]) for f in feet) / 2,
        )
