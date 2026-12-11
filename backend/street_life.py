"""Local street activity. People, dogs and leads share the simulation clock and collision geometry."""

from dataclasses import dataclass
import math
import random

from .world import clamp


@dataclass
class Walk:
    index: int
    x: float
    y: float
    angle: float
    extent: float
    speed: float
    phase: float
    role: str
    pair: bool
    floor: float | None = None

    def point(self, distance, side=0.0):
        c, s = math.cos(self.angle), math.sin(self.angle)
        return self.x + c * distance - s * side, self.y + s * distance + c * side


class StreetLife:
    def __init__(self, world, index):
        self.world = world
        self.walks = []
        self.cells = {}
        rng = random.Random(419)
        street = world.street

        def add(
            at, lane, extent, speed, phase, role="resident", pair=False, cross=False
        ):
            origin, yaw = street.sample(at, lane)
            angle = yaw + (1.12 if cross else 0.0)
            if not cross and any(
                abs(math.remainder(street.sample(at + offset)[1] - yaw, math.tau))
                > 0.22
                for offset in (-extent, extent)
            ):
                return False
            track = Walk(
                len(self.walks), *origin, angle, extent, speed, phase, role, pair
            )
            # Validate the complete walking corridor and its companion's side.
            # The street network itself curves, so do not extrapolate round a corner.
            lanes = [0.0]
            if role == "senior":
                lanes += [-0.76, -0.38, 0.38, 0.76]
            elif pair:
                lanes += [0.38]
            for j in range(math.ceil((extent + 1.15) * 2) + 1):
                u = -extent - 1.15 + j
                for side in lanes:
                    x, y = track.point(u, side)
                    z = world.ground(x, y)
                    clearance = 0.50 if role == "senior" else 0.39
                    for obstacle in index.near((x, y, z), 2.35):
                        # Leave space for the customer and the approach to a counter.
                        gap = (
                            2.35
                            if obstacle.kind in ("market", "locker")
                            else clearance + 0.25
                        )
                        if obstacle.distance(x, y) < gap:
                            return False
            self.register(track)
            return True

        # A resident and her dog pass the park seating near the beginning of each lap.
        add(-1.8, 1.68, 5.2, 0.66, -0.5, "senior")
        for at in (74, 204, 584, 895, 1312, 1696):
            for delta in (0.0, 6.0, -6.0, 14.0):
                if add(at + delta, 1.65, 5.4, 0.72, rng.uniform(0, math.tau), "senior"):
                    break
        at, i = 3.0, 0
        while at < street.length - 4:
            busy = (
                at < 157
                or 410 < at < 475
                or 905 < at < 970
                or 1370 < at < 1460
                or 1790 < at < 1860
            )
            lane = -1.62 if i % 2 == 0 else 1.62
            extent = rng.uniform(3.3, 6.3) if busy else rng.uniform(4.5, 8.2)
            pair = i % 5 == 2
            for delta in (0.0, 2.8, -2.8):
                if add(
                    at + delta,
                    lane,
                    extent,
                    rng.uniform(0.74, 1.32),
                    rng.uniform(0, math.tau),
                    pair=pair,
                ):
                    break
            at += rng.uniform(5.8, 8.8) if busy else rng.uniform(11.5, 18)
            i += 1
        for at in (27, 67, 154, 345, 475, 818, 1165, 1620, 1880):
            add(at, 0.0, 1.72, 0.73, rng.uniform(0, math.tau), cross=True)
        # Shoppers browse the raised arcade, walking along the shop windows.
        for fraction, speed in ((0.24, 0.31), (0.70, 0.42)):
            station = world.stairs_at + world.risers * 0.4
            station += (world.plaza_exit - station) * fraction
            p, yaw = world.route.sample(station, 1.25)
            self.register(
                Walk(
                    len(self.walks),
                    *p,
                    yaw,
                    1.35,
                    speed,
                    fraction * math.tau,
                    "shopper",
                    False,
                    world.floor,
                )
            )
        self.reset()

    def register(self, track):
        self.walks.append(track)
        self.cells.setdefault(
            (math.floor(track.x / 32), math.floor(track.y / 32)), []
        ).append(track)

    def reset(self):
        self.state = {}
        self.previous = {}
        self.hidden = set()

    def group(self, walk, u, yaw, phase):
        world = self.world
        x, y = walk.point(u)

        def actor(prefix, kind, x, y, role=None):
            z = walk.floor if walk.floor is not None else world.ground(x, y) + 0.057
            item = dict(
                id=prefix + str(walk.index),
                kind=kind,
                position=[x, y, z],
                yaw=yaw,
                phase=phase,
                velocity=[0.0, 0.0, 0.0],
                prediction=[],
            )
            if role:
                item["role"] = role
            return item

        owner = actor("P-", "pedestrian", x, y, walk.role)
        if walk.role == "senior":
            forward = 0.38 + 0.12 * math.sin(u * 0.88)
            right = 0.69 - 0.07 * math.sin(u * 1.2)
            dx = x + math.cos(yaw) * forward + math.sin(yaw) * right
            dy = y + math.sin(yaw) * forward - math.cos(yaw) * right
            dog = actor("D-", "dog", dx, dy)
            dog["owner"] = owner["id"]
            dog["phase"] = phase * 1.92 + 0.7
            z = min(dog["position"][2], owner["position"][2]) + 0.26
            leash = dict(
                id="L-" + str(walk.index),
                kind="leash",
                position=[(x + dx) / 2, (y + dy) / 2, z],
                yaw=math.atan2(dy - y, dx - x),
                length=math.hypot(dx - x, dy - y),
                velocity=[0.0, 0.0, 0.0],
                prediction=[],
                owner=owner["id"],
            )
            return [owner, dog, leash]
        if walk.pair:
            x, y = walk.point(u - 0.78, 0.36)
            other = actor("C-", "pedestrian", x, y, "resident")
            other["phase"] += 1.7
            return [owner, other]
        return [owner]

    def update(self, at, time, dt):
        active = {}
        state = {}
        hidden = set()
        cells = {}

        def reserve(item):
            if item["kind"] == "leash":
                return
            x, y, _ = item["position"]
            cells.setdefault((math.floor(x / 1.5), math.floor(y / 1.5)), []).append(
                item
            )

        def crowded(item, old):
            x, y, z = item["position"]
            cx, cy = math.floor(x / 1.5), math.floor(y / 1.5)
            for i in range(cx - 1, cx + 2):
                for j in range(cy - 1, cy + 2):
                    for other in cells.get((i, j), ()):
                        if other["id"].split("-")[1] == item["id"].split("-")[1]:
                            continue
                        xx, yy, zz = other["position"]
                        radius = (
                            0.73 if "dog" in (other["kind"], item["kind"]) else 0.60
                        )
                        d = (xx - x) ** 2 + (yy - y) ** 2
                        if (
                            abs(z - zz) < 1.2
                            and d < radius**2
                            and (
                                not old
                                or d
                                < (xx - old["position"][0]) ** 2
                                + (yy - old["position"][1]) ** 2
                                - 0.000001
                            )
                        ):
                            return True
            return False

        for item in self.previous.values():
            reserve(item)
        cx, cy = math.floor(at[0] / 32), math.floor(at[1] / 32)
        walks = (
            walk
            for i in range(cx - 3, cx + 4)
            for j in range(cy - 3, cy + 4)
            for walk in self.cells.get((i, j), ())
        )
        for walk in walks:
            if (walk.x - at[0]) ** 2 + (walk.y - at[1]) ** 2 > (68 + walk.extent) ** 2:
                continue
            if walk.index in self.hidden:
                hidden.add(walk.index)
                continue
            angle = walk.phase + time * walk.speed / walk.extent
            target = walk.extent * math.sin(angle)
            bearing = walk.angle if math.cos(angle) >= 0 else walk.angle + math.pi
            old_u, old_yaw, old_phase = self.state.get(
                walk.index, (target, bearing, walk.phase)
            )
            du = clamp(target - old_u, -walk.speed * dt, walk.speed * dt)
            u = old_u + du
            if abs(du) > 0.0001:
                bearing = walk.angle if du > 0 else walk.angle + math.pi
            yaw = old_yaw + clamp(
                math.remainder(bearing - old_yaw, math.tau), -3 * dt, 3 * dt
            )
            phase = old_phase + abs(du) * math.tau / (
                0.93 if walk.role == "senior" else 1.20
            )
            items = self.group(walk, u, yaw, phase)
            for item in items:
                if item["kind"] == "leash":
                    continue
                old = self.previous.get(item["id"])
                p = item["position"]
                distance = math.hypot(p[0] - at[0], p[1] - at[1])
                too_close = distance < 1.26 and (
                    not old
                    or distance
                    < math.hypot(old["position"][0] - at[0], old["position"][1] - at[1])
                    - 0.00001
                )
                if too_close or crowded(item, old):
                    if not old:
                        hidden.add(walk.index)
                        items = []
                        break
                    u, yaw, phase = old_u, old_yaw, old_phase
                    items = self.group(walk, u, yaw, phase)
                    break
            for item in items:
                old = self.previous.get(item["id"])
                if old:
                    item["velocity"] = [
                        (v - w) / dt for v, w in zip(item["position"], old["position"])
                    ]
                if math.dist(at[:2], item["position"][:2]) < 11:
                    item["prediction"] = [
                        [v + t * d for v, d in zip(item["position"], item["velocity"])]
                        for t in (0.75, 1.5, 2.25, 3.0)
                    ]
                active[item["id"]] = item
                reserve(item)
            state[walk.index] = (u, yaw, phase)
        self.previous, self.state, self.hidden = active, state, hidden
        return active
