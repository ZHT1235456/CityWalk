"""Street placement and playback of locally solved, floating-base motions."""

import math
from .sensing import BUFFER, swept_clearance
from .world import clamp
from .walking import Footsteps

KINDS = ("front", "side", "back")


def mix(a, b, u):
    return [x + (y - x) * u for x, y in zip(a, b)]


def interpolate_quat(a, b, u):
    dot = sum(x * y for x, y in zip(a, b))
    if dot < 0:
        b = [-q for q in b]
    q = mix(a, b, u)
    length = math.sqrt(sum(v * v for v in q))
    return [v / length for v in q]


class Maneuver:
    def __init__(self, kind, request):
        if kind not in (*KINDS, "reflex"):
            raise ValueError("未知临时动作")
        self.kind, self.request = kind, request
        self.phase, self.parts = "waiting", []
        self.elapsed, self.total = 0.0, 0.0
        self.passed = self.settled = False
        self.support_path = []

    @property
    def active(self):
        return self.phase not in ("completed", "cancelled", "unavailable", "skipped")

    def install(self, solution):
        self.parts = solution["parts"]
        self.names = solution["joints"]
        self.passed, self.settled = solution["passed"], solution["settled"]
        self.total = sum(s["duration"] for s in self.parts)
        self.space = []
        for part in self.parts:
            rows = part["samples"]
            if self.kind in KINDS:
                for i, flags in enumerate(part["contacts"]):
                    previous = part["contacts"][i - 1] if i else 0
                    if i % 5 and flags == previous and i + 1 < len(part["contacts"]):
                        continue
                    for foot in range(2):
                        if flags & (1 << foot):
                            at = 9 * i + 3 + 3 * foot
                            self.support_path.append(part["support"][at : at + 2])
            for i in range(0, len(part["contacts"]), 5):
                self.space.append(
                    (rows[i * 31], rows[i * 31 + 1], part["start"] + i * 0.02)
                )
            self.space.append((rows[-31], rows[-30], part["start"] + part["duration"]))

    def locate(self, x, y, z=0):
        return [
            self.origin[0] + self.c * x - self.s * y,
            self.origin[1] + self.s * x + self.c * y,
            self.origin[2] + z,
        ]

    def prepare(self, e):
        if not self.parts or e.world.tread(e.station) or e.level == "STOP":
            return False
        self.origin, self.heading = e.world.surface(e.scene, e.station, e.side)
        self.c, self.s = math.cos(self.heading), math.sin(self.heading)
        self.ch, self.sh = math.cos(self.heading / 2), math.sin(self.heading / 2)
        # Check the whole horizontal sweep, including predicted passers-by, before stopping.
        for x, y in self.support_path:
            foot = self.locate(x, y)
            if abs(e.world.ground(*foot[:2]) + 0.06 - foot[2]) > 0.04:
                return False
        obstacles = e.index.near(self.origin, 7)
        old = self.origin
        for x, y, at in self.space:
            pos = self.locate(x, y)
            if abs(e.world.ground(*pos[:2]) + 0.06 - pos[2]) > 0.16:
                return False
            if e.world.tread(e.station + x):
                return False
            if (
                swept_clearance(old, pos, obstacles, radius=0.80, height=2.65)[0]
                < BUFFER
            ):
                return False
            for o in e.mobile_solids:
                velocity = e.actors.get(o.id, {}).get("velocity", [0, 0])
                t = min(at, 3.0)
                if (
                    o.distance(pos[0] - velocity[0] * t, pos[1] - velocity[1] * t)
                    < 0.93
                ):
                    return False
            old = pos
        self.phase = "performing"
        self.initial_pose = e.pose
        return True

    def pose(self, e, time):
        # The locomotion controller and physical solver use the same named joints and Z-up model.
        time = clamp(time, 0.0, self.total)
        part = next(
            (p for p in reversed(self.parts) if p["start"] <= time + 1e-6),
            self.parts[0],
        )
        t = clamp(time - part["start"], 0, part["duration"])
        count = len(part["contacts"])
        i = min(int(t / 0.02), count - 2)
        end = min((i + 1) * 0.02, part["duration"])
        u = clamp((t - i * 0.02) / max(end - i * 0.02, 1e-7), 0, 1)
        poses = part["samples"]
        a, b = poses[i * 31 : (i + 1) * 31], poses[(i + 1) * 31 : (i + 2) * 31]
        p = mix(a[:3], b[:3], u)
        x, y, height = self.locate(*p)
        floor = e.world.ground(x, y) + 0.06
        w, qx, qy, qz = interpolate_quat(a[3:7], b[3:7], u)
        quat = [
            self.ch * w - self.sh * qz,
            self.ch * qx - self.sh * qy,
            self.ch * qy + self.sh * qx,
            self.ch * qz + self.sh * w,
        ]
        # Record the orientation and joint positions so that a saved walk also replays the flip.
        samples = part["support"]
        sensors = mix(
            samples[i * 9 : (i + 1) * 9], samples[(i + 1) * 9 : (i + 2) * 9], u
        )
        contacts = part["contacts"][i + (u >= 0.5)]
        feet = []
        for j, side in enumerate(("L", "R")):
            k = 3 + 3 * j
            foot = self.locate(*sensors[k : k + 3])
            grounded = bool(contacts & (1 << j))
            feet.append(
                dict(
                    foot=side,
                    position=foot,
                    target=foot,
                    contactTarget=foot,
                    pivot=0.0,
                    landingPosition=foot,
                    landingStation=e.station + sensors[k],
                    contact=grounded,
                    heading=self.heading,
                    pitch=0.0,
                    roll=0.0,
                    support="flat" if grounded else "swing",
                    predictionError=0,
                )
            )
        return dict(
            model="walker",
            position=[x, y, floor],
            baseHeight=height - floor,
            trackingPosition=[x, y, self.origin[2] + 0.83],
            rotation=[0, 0, self.heading],
            quaternion=quat,
            jointStates=dict(zip(self.names, mix(a[7:], b[7:], u))),
            com=self.locate(*sensors[:3]),
            feet=feet,
            gaitPhase=0,
            cadence=0.0,
            motionError=0,
        ), part["phase"]

    def rejoin(self, e):
        x, y = e.pose["position"][:2]
        at = e.station
        for _ in range(4):
            center, yaw = e.route.sample(at)
            at += clamp(
                (x - center[0]) * math.cos(yaw) + (y - center[1]) * math.sin(yaw), -2, 2
            )
        e.station = max(0, at)
        center, yaw = e.route.sample(e.station)
        e.side = -(x - center[0]) * math.sin(yaw) + (y - center[1]) * math.cos(yaw)
        e.yaw = yaw
        e.steps = Footsteps(e.world, e.scene)
        e.steps.update(e.station, e.side, e.phase, e.stride, e.side, 0, 0)
        e._scan()
        e._plan()
        e.speed = e.yaw_rate = e.lateral_speed = 0
        e.midpoint = None
        self.phase = "returning"
        self.exit_pose = e.pose
        self.exit_time = 0.0

    def step(self, e, dt):
        if self.phase == "waiting":
            if self.kind == "reflex":
                if not self.parts:
                    return True
                self.c, self.s = math.cos(self.heading), math.sin(self.heading)
                self.ch, self.sh = (
                    math.cos(self.heading / 2),
                    math.sin(self.heading / 2),
                )
                self.phase = "balancing"
                self.initial_pose = e.pose
                self.elapsed = -dt
            else:
                if e.tick_id % 3 or not self.prepare(e):
                    return False
                self.elapsed = -0.24
            e.speed = e.yaw_rate = e.lateral_speed = 0
        e.duration = max(e.duration, e.time)
        e.midpoint = None
        e.motor_mid = None
        old = e.pose["position"]
        if self.phase == "returning":
            self.exit_time += dt
            e.steps.settle(e.station, e.side, self.exit_pose["feet"], dt)
            target = e._pose_at(e.station, e.phase)
            e.pose = blend_pose(self.exit_pose, target, min(1, self.exit_time / 0.42))
            if self.exit_time >= 0.42:
                self.phase = "completed"
                e._update_pose(target)
        elif self.phase == "stopped":
            e.velocity = [0.0, 0.0, 0.0]
            return True
        else:
            self.elapsed += dt
            pose, phase = self.pose(e, self.elapsed)
            if self.elapsed < 0:
                pose = blend_pose(
                    self.initial_pose, pose, clamp(1 + self.elapsed / 0.24, 0, 1)
                )
            else:
                if self.elapsed >= dt:
                    e.motor_mid = self.pose(e, self.elapsed - 0.5 * dt)[0]
                self.phase = phase
            e.pose = pose
            if self.elapsed + 1e-6 >= self.total:
                if self.settled:
                    self.rejoin(e)
                else:
                    self.phase = "stopped"
        e.velocity = [(v - p) / dt for v, p in zip(e.pose["position"], old)]
        e.odometer += math.dist(e.pose["position"][:2], old[:2])
        if e.tick_id % 3 == 0:
            e.trace = (e.trace + [e.pose["position"]])[-70:]
        for foot in e.pose["feet"]:
            side = foot["foot"]
            e.foot_trails[side] = (e.foot_trails[side] + [foot["position"]])[-16:]
        return True

    def info(self):
        return dict(
            collision=self.collision
            if self.kind == "reflex" and self.phase == "waiting"
            else None,
            kind=self.kind,
            requestId=self.request,
            phase=self.phase,
            passed=self.passed
            if self.phase in ("returning", "completed", "stopped")
            else None,
        )


def orientation(p):
    if "quaternion" in p:
        return p["quaternion"]
    roll, pitch, yaw = [v / 2 for v in p["rotation"]]
    cr, sr, cp, sp, cy, sy = (
        math.cos(roll),
        math.sin(roll),
        math.cos(pitch),
        math.sin(pitch),
        math.cos(yaw),
        math.sin(yaw),
    )
    return [
        cy * cr * cp - sy * sr * sp,
        cy * sr * cp - sy * cr * sp,
        cy * cr * sp + sy * sr * cp,
        sy * cr * cp + cy * sr * sp,
    ]


def blend_pose(a, b, u):
    u = u * u * (3 - 2 * u)
    out = b.copy()
    for field in ("position", "trackingPosition", "com"):
        out[field] = mix(a[field], b[field], u)
    out["baseHeight"] = a["baseHeight"] + (b["baseHeight"] - a["baseHeight"]) * u
    out["jointStates"] = {
        j: v + (b["jointStates"][j] - v) * u for j, v in a["jointStates"].items()
    }

    out["quaternion"] = interpolate_quat(orientation(a), orientation(b), u)
    return out
