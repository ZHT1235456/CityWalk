"""Metric range imaging, finite robot clearance and a distilled depth classifier."""

import json
import math
from dataclasses import dataclass, field
from importlib.resources import files

RANGE = 9.0
WIDTH, HEIGHT = 49, 9
HANGLES = [math.radians((i - 24) * 2) for i in range(WIDTH)]
VANGLES = [math.tan(math.radians(-24 + 4 * i)) for i in range(HEIGHT)]
BODY_RADIUS = 0.64
BODY_HEIGHT = 1.60
# The published shoes reach 0.1542 m from their sole frames, including tilt.
SHOE_RADIUS = 0.160
BUFFER = 0.09
WEIGHTS = json.loads(
    files("backend").joinpath("depth_policy.json").read_text(encoding="utf-8")
)

STEERING = json.loads(
    files("backend").joinpath("steering_policy.json").read_text(encoding="utf-8")
)


def depth_features(depth, center):
    return [
        1.0 - min(RANGE, depth[row][center + col]) / RANGE
        for row in (1, 3, 5, 7)
        for col in range(-16, 17, 2)
    ]


def lateral_proposals(depth):
    values = depth_features(depth, 24)
    embedding = [
        bias + sum(v * w for v, w in zip(values, weights))
        for weights, bias in zip(STEERING["image"], STEERING["bias"])
    ]
    steps = STEERING["steps"]
    proposals = []
    for seed in STEERING["seeds"]:
        z = seed
        for i in range(steps):
            t = i / steps
            velocity = STEERING["intercept"] + sum(
                out * math.tanh(a + state[0] * z + state[1] * t)
                for a, state, out in zip(embedding, STEERING["state"], STEERING["out"])
            )
            z += velocity / steps
        proposals.append(1.55 * max(-1.0, min(1.0, z)))
    return proposals


@dataclass
class Solid:
    id: str
    kind: str
    x: float
    y: float
    bottom: float
    length: float
    width: float
    height: float
    yaw: float = 0.0
    c: float = field(init=False)
    s: float = field(init=False)

    def __post_init__(self):
        self.c, self.s = math.cos(self.yaw), math.sin(self.yaw)
        self.a, self.b = self.length * 0.5, self.width * 0.5
        self.bound = math.hypot(self.a, self.b)

    def local(self, x, y):
        x, y = x - self.x, y - self.y
        return x * self.c + y * self.s, -x * self.s + y * self.c

    def distance(self, x, y):
        u, v = self.local(x, y)
        dx, dy = abs(u) - self.a, abs(v) - self.b
        return math.hypot(max(0.0, dx), max(0.0, dy)) + min(0.0, max(dx, dy))

    def band(self, bottom, top):
        return self.bottom + self.height > bottom + 0.015 and self.bottom < top

    def hit(self, x, y, dx, dy):
        u, v = self.local(x, y)
        a, b = dx * self.c + dy * self.s, -dx * self.s + dy * self.c
        lo, hi = 0.0, RANGE
        for origin, rate, half in ((u, a, self.a), (v, b, self.b)):
            if abs(rate) < 1e-8:
                if abs(origin) > half:
                    return None
            else:
                near, far = (-half - origin) / rate, (half - origin) / rate
                lo = max(lo, min(near, far))
                hi = min(hi, max(near, far))
                if lo > hi:
                    return None
        return lo, hi


class SolidIndex:
    def __init__(self, rows):
        self.cells = {}
        self.solids = [Solid(*row) for row in rows]
        for o in self.solids:
            ex, ey = abs(o.c) * o.a + abs(o.s) * o.b, abs(o.s) * o.a + abs(o.c) * o.b
            for i in range(math.floor((o.x - ex) / 8), math.floor((o.x + ex) / 8) + 1):
                for j in range(
                    math.floor((o.y - ey) / 8), math.floor((o.y + ey) / 8) + 1
                ):
                    self.cells.setdefault((i, j), []).append(o)

    def near(self, p, r):
        hits = {}
        for i in range(math.floor((p[0] - r) / 8), math.floor((p[0] + r) / 8) + 1):
            for j in range(math.floor((p[1] - r) / 8), math.floor((p[1] + r) / 8) + 1):
                for o in self.cells.get((i, j), ()):
                    if (
                        o.id not in hits
                        and o.distance(*p[:2]) < r
                        and o.band(p[2] - 0.5, p[2] + 2.5)
                    ):
                        hits[o.id] = o
        return list(hits.values())


def depth_risk(depth, center):
    values = depth_features(depth, center)
    hidden = [
        max(0.0, b + sum(v * w for v, w in zip(values, weights)))
        for weights, b in zip(WEIGHTS["hidden"], WEIGHTS["bias"])
    ]
    logit = WEIGHTS["intercept"] + sum(a * b for a, b in zip(hidden, WEIGHTS["out"]))
    return 1.0 / (1.0 + math.exp(-max(-35.0, min(35.0, logit))))


def observe(p, yaw, objects, camera, lidar, grade=(0.0, 0.0)):
    x, y, z = p
    depth = [[RANGE] * WIDTH for _ in range(HEIGHT)]
    cloud = []
    seen = {}
    if camera:
        for i, angle in enumerate(HANGLES):
            dx, dy = math.cos(yaw + angle), math.sin(yaw + angle)
            hits = [(o, interval) for o in objects if (interval := o.hit(x, y, dx, dy))]
            slope = grade[0] * dx + grade[1] * dy
            for j, v in enumerate(VANGLES):
                far = min(RANGE, 1.34 / (slope - v)) if v < slope else RANGE
                first = None
                for o, (lo, hi) in hits:
                    bottom, top = o.bottom - z - 1.34, o.bottom + o.height - z - 1.34
                    if abs(v) < 1e-7:
                        if not bottom <= 0 <= top:
                            continue
                    else:
                        v1, v2 = bottom / v, top / v
                        lo, hi = max(lo, min(v1, v2)), min(hi, max(v1, v2))
                    if lo <= hi and lo < far:
                        far, first = lo, o
                depth[j][i] = far
                if first:
                    seen[first.id] = first
    if lidar:
        for i in range(96):
            angle = yaw + math.tau * i / 96
            dx, dy = math.cos(angle), math.sin(angle)
            rays = [(o, v[0]) for o in objects if (v := o.hit(x, y, dx, dy))]
            for h in (0.28, 0.88):
                candidates = [
                    (d, o) for o, d in rays if o.bottom <= z + h <= o.bottom + o.height
                ]
                if candidates:
                    dist, o = min(candidates, key=lambda item: item[0])
                    seen[o.id] = o
                    cloud.append([x + dx * dist, y + dy * dist, z + h])
    risks = [depth_risk(depth, i) for i in (16, 24, 32)] if camera else [0.0] * 3
    return depth, cloud, list(seen.values()), risks


def swept_clearance(a, b, objects, radius=BODY_RADIUS, height=BODY_HEIGHT, below=0.0):
    # The signed distance to a solid is 1-Lipschitz. Subtracting half a sample
    # interval bounds clearance along the whole segment, including either endpoint.
    length = math.dist(a[:2], b[:2])
    count = max(1, math.ceil(length / 0.12))
    nearest = math.inf
    block = None
    for o in objects:
        if not o.band(min(a[2], b[2]) - below, max(a[2], b[2]) + height):
            continue
        local_min = math.inf
        for j in range(count + 1):
            t = j / count
            d = (
                o.distance(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))
                - radius
                - length / (2 * count)
            )
            local_min = min(local_min, d)
        if length and local_min < BUFFER:
            # The entire segment stays beyond each separating face at least
            # as far as its nearer endpoint. This second conservative bound
            # is exact for a tangential step beside a flat surface.
            x0, y0 = o.local(*a[:2])
            x1, y1 = o.local(*b[:2])
            face = max(
                min(x0, x1) - o.a,
                -max(x0, x1) - o.a,
                min(y0, y1) - o.b,
                -max(y0, y1) - o.b,
            )
            local_min = max(local_min, face - radius)
        if local_min < nearest:
            nearest, block = local_min, o
    return nearest, block
