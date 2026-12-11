"""Contact timing and world-space foot placements for the robot walking controller."""

import json
import math
from copy import copy, deepcopy
from dataclasses import dataclass
from importlib.resources import files

from .world import STEP_RUN, clamp

REFERENCE = json.loads(
    files("backend").joinpath("walk_reference.json").read_text(encoding="utf-8")
)
DUTY = REFERENCE["support"]
CYCLE_SECONDS = REFERENCE["duration"]
CURVES = REFERENCE["curves"]
HEEL, TOE = -0.082, 0.133
# Forward/vertical support vertices of each PM01 outsole in its sole frame.
# Only vertices that can touch the floor within the permitted rocker angles are needed.
SOLE_PROFILE = {
    "L": (
        (-0.08874, 0.00011),
        (-0.08792, 0.00002),
        (-0.08675, -0.00001),
        (-0.08213, -0.00012),
        (-0.02093, -0.00107),
        (0.08820, -0.00022),
        (0.10509, 0.00005),
        (0.14532, 0.02144),
        (0.14662, 0.02233),
    ),
    "R": (
        (-0.08902, 0.00025),
        (-0.08754, 0.00001),
        (-0.08173, -0.00047),
        (-0.01924, -0.00193),
        (0.10069, -0.00136),
        (0.12785, 0.01176),
        (0.14460, 0.02108),
        (0.14524, 0.02144),
        (0.14655, 0.02233),
    ),
}


def sole_height(side, angle):
    sine, cosine = math.sin(angle), math.cos(angle)
    return max(x * sine - z * cosine for x, z in SOLE_PROFILE[side])


FLAT_HEIGHT = {side: sole_height(side, 0.0) for side in SOLE_PROFILE}


def smooth(t):
    t = clamp(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def mix(a, b, t):
    return a + (b - a) * t


def angle_mix(a, b, t):
    return a + t * math.atan2(math.sin(b - a), math.cos(b - a))


def sample(name, phase):
    values = CURVES[name]
    n = len(values)
    f = (phase % 1.0) * n
    i = int(f)
    a = values[i % n]
    if name == "swingAdvance":
        b = values[i + 1] if i + 1 < n else 1.0
    else:
        b = values[(i + 1) % n]
    return mix(a, b, f - i)


def stride_length(action, speed, terrain_scale=1.0):
    # One stride is the distance between successive landings of the same foot.
    if action == "stairs":
        return 2 * STEP_RUN
    if action == "step_over":
        return 0.73
    if action == "sideways":
        return 0.39
    if action == "duck":
        return 0.63
    return terrain_scale * clamp(
        0.48 + 0.65 * speed / terrain_scale, 0.48, 1.12 * CYCLE_SECONDS
    )


@dataclass(frozen=True)
class Landing:
    station: float
    offset: float
    position: tuple
    yaw: float
    pitch: float
    roll: float


@dataclass
class Track:
    cycle: int
    plant: Landing
    next: Landing
    moving: bool = False


class Footsteps:
    def __init__(self, world, scene):
        self.world, self.scene = world, scene
        self.tracks = {}
        self.rest = None
        self.settled = False
        self.speed = self.goal_speed = 0.0
        self.action = "forward"
        self.terrain_scale = 1.0
        self.cross_slope = 0.0
        self.previous_center = None
        self.forward_fraction = 1.0

    def fit_ground(self, station, offset, action):
        self.terrain_scale, self.cross_slope = 1.0, 0.0
        if action != "forward":
            return

        def height(ds, du):
            return self.world.surface(self.scene, station + ds, offset + du)[0][2]

        rise = (height(0.25, 0.0) - height(-0.25, 0.0)) / 0.5
        self.cross_slope = math.atan((height(0.0, 0.12) - height(0.0, -0.12)) / 0.24)
        inclination = math.hypot(math.atan(rise), 0.85 * self.cross_slope)
        self.terrain_scale = 1.0 - 0.28 * smooth((inclination - 0.055) / 0.18)

    def snapshot(self):
        other = copy(self)
        if self.rest is not None:
            other.rest = deepcopy(self.rest)
        other.tracks = {side: copy(track) for side, track in self.tracks.items()}
        return other

    def settle(self, station, offset, feet, dt):
        if self.rest is None:
            goals = {f["foot"]: self.landing(f["foot"], station, offset) for f in feet}
            # Complete the airborne step first, then bring the trailing leg alongside it.
            order = sorted(
                feet,
                key=lambda f: (
                    f["contact"],
                    -math.dist(f["target"], goals[f["foot"]].position),
                ),
            )
            queue = [
                f["foot"]
                for f in order
                if not f["contact"]
                or math.dist(f["target"], goals[f["foot"]].position) > 0.015
                or abs(f["pitch"] - goals[f["foot"]].pitch) > 0.045
            ]
            self.rest = {
                "goals": goals,
                "feet": {f["foot"]: f.copy() for f in feet},
                "queue": queue,
                "elapsed": 0.0,
            }
        r = self.rest
        if r["queue"]:
            side = r["queue"][0]
            f = r["feet"][side]
            start = r.setdefault("start", f.copy())
            goal = r["goals"][side]
            r["elapsed"] += dt
            t = min(1.0, r["elapsed"] / 0.32)
            u = smooth(t)
            pos = [mix(a, b, u) for a, b in zip(start["target"], goal.position)]
            pos[2] += 0.04 * math.sin(math.pi * t) ** 2
            f.update(
                target=pos,
                contactTarget=pos,
                pivot=0.0,
                heading=angle_mix(start["heading"], goal.yaw, u),
                pitch=mix(start["pitch"], goal.pitch, u),
                roll=mix(start["roll"], goal.roll, u),
                contact=t >= 1.0,
                support="flat" if t >= 1.0 else "swing",
                landingStation=goal.station,
                landingPosition=list(goal.position),
            )
            if t >= 1.0:
                r["queue"].pop(0)
                r["elapsed"] = 0.0
                del r["start"]
        self.settled = not r["queue"]

    def resume(self, phase):
        for side, shift in (("L", 0.0), ("R", 0.5)):
            foot = self.rest["feet"][side]
            goal = self.rest["goals"][side]
            plant = Landing(
                goal.station,
                goal.offset,
                tuple(foot["target"]),
                foot["heading"],
                goal.pitch,
                goal.roll,
            )
            self.tracks[side] = Track(math.floor(phase + shift), plant, plant)
        self.rest = None
        self.settled = False

    def landing(self, side, s, offset, turn=0.0):
        route = self.world.routes[self.scene]
        tread = self.world.tread(s)
        on_tread = tread is not None
        if tread:
            center = (
                math.floor(s / route.length) * route.length
                + self.world.stairs_at
                + tread[0]
            )
            # A long landing fits several natural steps. Keep heel and toes on it
            # without pulling both feet to its geometric midpoint.
            half = tread[1] / 2
            s = (
                center
                if tread[1] <= STEP_RUN + 0.001
                else clamp(s, center - half - HEEL + 0.015, center + half - TOE - 0.015)
            )
        _, heading = route.sample(s)
        if on_tread:
            turn = 0.0
        else:
            # Look through a corner before touchdown, then lock that orientation
            # for the entire stance along with the ground contact.
            a, _ = route.sample(s - 0.15)
            b, _ = route.sample(s + 0.22)
            tangent = math.atan2(b[1] - a[1], b[0] - a[0])
            turn += angle_mix(heading, tangent, 0.82) - heading
            turn = clamp(turn, -0.68, 0.68)
        width = 0.095 if side == "L" else -0.095
        s -= math.sin(turn) * width
        lateral = offset + math.cos(turn) * width
        p, _ = self.world.surface(self.scene, s, lateral)
        if on_tread:
            pitch, roll = 0.0, 0.0
        else:
            ahead, _ = self.world.surface(self.scene, s + 0.105, lateral)
            back, _ = self.world.surface(self.scene, s - 0.105, lateral)
            left, _ = self.world.surface(self.scene, s, lateral + 0.10)
            right, _ = self.world.surface(self.scene, s, lateral - 0.10)
            longitudinal = (ahead[2] - back[2]) / 0.21
            transverse = (left[2] - right[2]) / 0.20
            pitch = -clamp(
                math.atan(longitudinal * math.cos(turn) + transverse * math.sin(turn)),
                -0.32,
                0.32,
            )
            roll = clamp(
                math.atan(transverse * math.cos(turn) - longitudinal * math.sin(turn)),
                -0.24,
                0.24,
            )
        # Settle/resume and walking share the same calibrated flat-foot datum.
        p = [p[0], p[1], p[2] + FLAT_HEIGHT[side] / math.cos(pitch)]
        return Landing(s, lateral, tuple(p), heading + turn, pitch, roll)

    def supported_offset(self, station, current, requested, phase, stride):
        # Keep the pelvis above the support foot during a sideways transfer. The
        # remaining displacement is made by the following steps, without foot sliding.
        point, yaw = self.world.route.sample(station)
        cs, sn = math.cos(yaw), math.sin(yaw)
        lo, hi = sorted((current, requested))
        for side, shift in (("L", 0.0), ("R", 0.5)):
            if (phase + shift) % 1.0 >= DUTY:
                continue
            plant, _ = self.pair(side, phase, station, current, stride)
            x, y = plant.position[0] - point[0], plant.position[1] - point[1]
            forward, lateral = x * cs + y * sn, -x * sn + y * cs
            span = math.sqrt(max(0.0064, 0.465**2 - forward**2))
            if requested > current:
                hi = min(hi, max(current, lateral + span))
            elif requested < current:
                lo = max(lo, min(current, lateral - span))
        return clamp(requested, lo, hi)

    def support_progress(self, start, end, phase):
        """Advance the pelvis only as far as a loaded leg can reach."""
        dx, dy = end[0] - start[0], end[1] - start[1]
        length2 = dx * dx + dy * dy
        if length2 < 1e-10:
            return 1.0
        fraction = 1.0
        for side, shift in (("L", 0.0), ("R", 0.5)):
            track = self.tracks.get(side)
            cycle, progress = divmod(phase + shift, 1.0)
            if not track or progress >= DUTY or int(cycle) != track.cycle:
                continue
            x, y = track.plant.position[:2]
            rx, ry = start[0] - x, start[1] - y
            limit2 = max(0.46**2, rx * rx + ry * ry)
            if (rx + dx) ** 2 + (ry + dy) ** 2 <= limit2:
                continue
            dot = rx * dx + ry * dy
            root = math.sqrt(
                max(0.0, dot * dot - length2 * (rx * rx + ry * ry - limit2))
            )
            fraction = min(fraction, clamp((root - dot) / length2, 0.0, 1.0))
        return fraction

    def predict(self, side, progress, station, offset, stride, goal_offset):
        # Change lateral placement between steps, never slide a loaded foot.
        left = 1.0 - progress + 0.285
        horizon = left * stride / max(0.35, self.speed)
        spread = min(0.49, 0.56 * horizon)
        steer = clamp(goal_offset - offset, -spread, spread)
        distance = 0.0
        speed = self.speed
        # During acceleration the next planted foot must match the future
        # stride, even though the current stride is still short.
        while left > 0.0 and abs(self.goal_speed - speed) > 0.001:
            speed += clamp(self.goal_speed - speed, -0.10, 0.0425)
            future_stride = stride_length(self.action, speed, self.terrain_scale)
            advance = min(left, 0.05 * speed / future_stride)
            distance += advance * future_stride
            left -= advance
        distance += left * (
            stride
            if abs(self.speed - self.goal_speed) < 0.001
            else stride_length(self.action, speed, self.terrain_scale)
        )
        forward = distance * self.forward_fraction
        turn = clamp(math.atan2(steer, max(0.15, forward)), -0.58, 0.58)
        return self.landing(side, station + forward, offset + steer, turn)

    def update(
        self,
        station,
        offset,
        phase,
        stride,
        goal_offset,
        speed=0.0,
        goal_speed=0.0,
        action="forward",
    ):
        if self.previous_center:
            ds = station - self.previous_center[0]
            sideways = offset - self.previous_center[1]
            if ds > 0.001:
                self.forward_fraction = ds / math.hypot(ds, 1.18 * sideways)
        self.previous_center = (station, offset)
        self.speed, self.goal_speed, self.action = speed, goal_speed, action
        for side, shift in (("L", 0.0), ("R", 0.5)):
            cycle, progress = divmod(phase + shift, 1.0)
            cycle = int(cycle)
            t = self.tracks.get(side)
            if t is None:
                plant = self.landing(side, station, offset)
                t = self.tracks[side] = Track(cycle, plant, plant)
            if t.cycle != cycle:
                plant = t.next
                center, _ = self.world.route.sample(station, offset)
                reach = math.dist(center, plant.position[:2])
                if reach > 0.445:
                    # Commit a reachable touchdown once. The chosen plant then stays
                    # fixed in world space throughout its subsequent support phase.
                    scale = 0.43 / reach
                    foot_width = 0.095 if side == "L" else -0.095
                    plant = self.landing(
                        side,
                        station + scale * (plant.station - station),
                        offset + scale * (plant.offset - offset) - foot_width,
                    )
                t.cycle, t.plant, t.moving = cycle, plant, False
            if not t.moving:
                t.next = self.predict(
                    side, progress, station, offset, stride, goal_offset
                )
                t.moving = progress >= DUTY
            elif progress < 0.87:
                revised = self.predict(
                    side, progress, station, offset, stride, goal_offset
                )
                if abs(revised.offset - t.next.offset) > 0.045:
                    # Retarget early swing only. Corrections shrink as the sole
                    # approaches the ground instead of jumping to a new waypoint.
                    limit = 0.040 * clamp((0.87 - progress) / (0.87 - DUTY), 0, 1)
                    foot_width = 0.095 if side == "L" else -0.095
                    _, reference = self.world.route.sample(t.next.station)
                    turn = angle_mix(0.0, t.next.yaw - reference, 1.0)
                    t.next = self.landing(
                        side,
                        t.next.station
                        + math.sin(turn) * foot_width
                        + clamp(revised.station - t.next.station, -limit, limit),
                        t.next.offset
                        - math.cos(turn) * foot_width
                        + clamp(revised.offset - t.next.offset, -limit, limit),
                        turn,
                    )

    def pair(self, side, phase, station, offset, stride):
        if self.rest is not None:
            g = self.rest["goals"][side]
            return g, g
        shift = 0.0 if side == "L" else 0.5
        cycle, progress = divmod(phase + shift, 1.0)
        t = self.tracks.get(side)
        if t is None:
            plant = self.landing(side, station + (0.285 - progress) * stride, offset)
            return plant, self.predict(side, progress, station, offset, stride, offset)
        if int(cycle) > t.cycle:
            return t.next, self.predict(side, progress, station, offset, stride, offset)
        return t.plant, t.next

    def target(self, side, phase, station, offset, stride, action, drive):
        if self.rest is not None:
            return self.rest["feet"][side].copy()
        progress = (phase + (0.0 if side == "L" else 0.5)) % 1
        plant, following = self.pair(side, phase, station, offset, stride)
        contact = progress < DUTY or drive < 0.001
        pitch = sample("footPitch", progress)
        rocker = clamp(pitch * (0.53 if pitch > 0 else 0.72), -0.33, 0.66) * drive
        if action in ("stairs", "sideways", "step_over", "duck"):
            rocker *= 0.18 if action == "stairs" else 0.40
        if progress < DUTY and abs(rocker) < 0.055:
            rocker = 0.0
        u = clamp((progress - DUTY) / (1.0 - DUTY), 0.0, 1.0)
        if contact:
            fraction = 0.0
        else:
            fraction = clamp(sample("swingAdvance", progress), 0.0, 1.0)
        heading = angle_mix(plant.yaw, following.yaw, fraction)
        grade = mix(plant.pitch, following.pitch, fraction)
        sole_pitch = grade + rocker
        roll = mix(plant.roll, following.roll, fraction)
        center = [
            mix(a, b, fraction) for a, b in zip(plant.position, following.position)
        ]
        if not contact:
            clearance = sample("clearance", progress) * 0.83
            contour = math.sin(math.pi * u) ** 2
            clearance += (0.074 if action == "stairs" else 0.018) * contour
            at = mix(plant.station, following.station, fraction)
            lat = mix(plant.offset, following.offset, fraction)
            surface = self.world.surface(self.scene, at, lat)[0][2]
            if action == "stairs":
                # Raise the swing foot before reaching a higher riser.
                dz = following.position[2] - plant.position[2]
                clearance += max(0.0, dz) * 0.62 * contour
            body, _ = self.world.route.sample(station, offset)
            dx, dy = center[0] - body[0], center[1] - body[1]
            reach = math.hypot(dx, dy)
            if reach > 0.465:
                center[0], center[1] = (
                    body[0] + 0.465 * dx / reach,
                    body[1] + 0.465 * dy / reach,
                )
                surface = max(surface, self.world.ground(center[0], center[1]) + 0.06)
            center[2] = max(center[2] + clearance, surface + 0.016 * contour)
        # Heel and toe are contact points on the rigid sole. Roll around the
        # loaded edge instead of rotating a flat shoe through the ground.
        pivot = HEEL if rocker < 0.0 else TOE if rocker > 0.0 else 0.0
        anchor = [
            center[0] + math.cos(heading) * pivot * math.cos(grade),
            center[1] + math.sin(heading) * pivot * math.cos(grade),
            center[2] - pivot * math.sin(grade),
        ]
        # A curved toe rises above the sole plane. Match the actual contact
        # height throughout roll-over while keeping the planted foot anchored.
        anchor[2] += (
            sole_height(side, rocker) - FLAT_HEIGHT[side] - pivot * math.sin(rocker)
        ) / math.cos(grade)
        center = [
            anchor[0] - math.cos(heading) * pivot * math.cos(sole_pitch),
            anchor[1] - math.sin(heading) * pivot * math.cos(sole_pitch),
            anchor[2] + pivot * math.sin(sole_pitch),
        ]
        return dict(
            foot=side,
            contact=contact,
            target=center,
            contactTarget=anchor,
            pivot=pivot,
            support=("heel" if pivot < 0 else "toe" if pivot > 0 else "flat")
            if contact
            else "swing",
            landingStation=plant.station,
            landingPosition=list(plant.position),
            heading=heading,
            pitch=sole_pitch,
            roll=roll,
        )
