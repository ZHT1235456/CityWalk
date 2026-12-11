"""Metric ENU geometry, pedestrian routing and scenario fixtures."""

from bisect import bisect_right
from heapq import heappop, heappush
import math


def clamp(x, lower, upper):
    return max(lower, min(upper, x))


def shortest_walk(data):
    nodes = {int(k): v for k, v in data["nodes"].items()}
    graph = {k: [] for k in nodes}
    for a, b in data["edges"]:
        length = math.dist(nodes[a], nodes[b])
        graph[a].append((b, length))
        graph[b].append((a, length))
    start, goal = data["start"], data["goal"]
    queue, best, parents = [(0, start)], {start: 0}, {}
    while queue:
        cost, node = heappop(queue)
        if cost != best[node]:
            continue
        if node == goal:
            route = [goal]
            while route[-1] != start:
                route.append(parents[route[-1]])
            return [nodes[n] for n in reversed(route)]
        for other, weight in graph[node]:
            new = cost + weight
            if new < best.get(other, math.inf):
                best[other], parents[other] = new, node
                heappush(queue, (new, other))
    raise ValueError("OSM walk endpoints are disconnected")


class Route:
    def __init__(self, points):
        self.points = [points[0]]
        self.stations = [0.0]
        for p in points[1:]:
            length = math.dist(self.points[-1], p)
            if length > 0.02:
                self.stations.append(self.stations[-1] + length)
                self.points.append(p)
        self.length = self.stations[-1]
        self.tangents = [
            ((b[0] - a[0]) / (t - s), (b[1] - a[1]) / (t - s))
            for a, b, s, t in zip(
                self.points, self.points[1:], self.stations, self.stations[1:]
            )
        ]
        closed = math.dist(self.points[0], self.points[-1]) < 0.02
        self.joins = []
        for i in range(len(self.points)):
            a = self.tangents[i - 1 if i else -1 if closed else 0]
            b = self.tangents[i if i < len(self.tangents) else 0 if closed else -1]
            x, y = a[0] + b[0], a[1] + b[1]
            length = math.hypot(x, y)
            self.joins.append((x / length, y / length) if length > 0.001 else b)

    def sample(self, s, side=0.0):
        s = clamp(s, 0.0, self.length)
        i = min(len(self.points) - 2, bisect_right(self.stations, s) - 1)
        a, b = self.points[i : i + 2]
        length = self.stations[i + 1] - self.stations[i]
        dx, dy = self.tangents[i]
        u = s - self.stations[i]
        x, y = a[0] + dx * u, a[1] + dy * u
        width = min(0.65, length * 0.5)
        margin = min(u, length - u)
        if margin < width:
            nx, ny = self.joins[i if u < length * 0.5 else i + 1]
            t = margin / width
            dx, dy = nx + (dx - nx) * t, ny + (dy - ny) * t
            norm = math.hypot(dx, dy)
            dx, dy = dx / norm, dy / norm
        return [x - dy * side, y + dx * side], math.atan2(dy, dx)


SCENES = ("journey",)
TEST_OBSTACLES = [
    dict(id="O-01", kind="bar", station=6.0, width=1.55, height=0.15, length=0.22),
    dict(id="O-02", kind="gap", station=13.0, width=0.48, height=1.05, length=1.2),
    dict(id="O-03", kind="lintel", station=20.0, width=1.55, height=1.21, length=0.9),
    dict(id="O-04", kind="block", station=28.0, width=1.0, height=0.94, length=0.7),
]
STEP_RUN, STEP_RISE, RISERS, LANDING, STAIR_START = 0.40, 0.145, 7, 1.8, 5.0


def stair_height(s):
    t = s - STAIR_START
    total = 2 * RISERS * STEP_RUN + LANDING
    if not 0 <= t < total:
        return 0.0
    level = min(RISERS, 1 + math.floor(min(t, total - t - 1e-8) / STEP_RUN))
    return max(0, level) * STEP_RISE


class Loop(Route):
    def sample(self, s, side=0.0):
        return super().sample(s % self.length, side)


class World:
    def __init__(self, data):
        self.data, self.grid = data, data["dem"]
        self.course = data["circuit"]
        self.route = Loop(self.course["path"])
        self.street = Loop(self.course.get("sidewalk", self.course["path"]))
        self.routes = {"journey": self.route}
        self.stairs_at = self.course["stairsAt"]
        self.width = self.course["width"]
        self.risers = self.course.get("forecourt", {}).get("risers", 5)
        self.inner_edge = self.course.get("forecourt", {}).get("innerEdge", 2.02)
        self.stair_base = self.ground(*self.route.sample(self.stairs_at)[0]) + 0.06
        self.floor = self.stair_base + self.risers * STEP_RISE
        # Locate the flush uphill exit on the actual terrain height profile.
        lo = self.stairs_at + self.risers * STEP_RUN
        hi = lo
        while (
            hi < self.stairs_at + 42
            and self.ground(*self.route.sample(hi)[0]) + 0.06 < self.floor
        ):
            hi += 0.25
        for _ in range(20):
            mid = (lo + hi) * 0.5
            if self.ground(*self.route.sample(mid)[0]) + 0.06 < self.floor:
                lo = mid
            else:
                hi = mid
        self.plaza_exit = hi

    def ground(self, e, n):
        g = self.grid
        cx = clamp((e - g["x"]) / g["step"], 0, g["cols"] - 1.00001)
        cy = clamp((n - g["y"]) / g["step"], 0, g["rows"] - 1.00001)
        ix, iy = int(cx), int(cy)
        u, v = cx - ix, cy - iy
        i = iy * g["cols"] + ix
        vals, cols = g["values"], g["cols"]
        if u + v <= 1:
            return vals[i] * (1 - u - v) + vals[i + 1] * u + vals[i + cols] * v
        return (
            vals[i + cols + 1] * (u + v - 1)
            + vals[i + 1] * (1 - v)
            + vals[i + cols] * (1 - u)
        )

    def tread(self, s):
        t = (s % self.route.length) - self.stairs_at
        total = self.plaza_exit - self.stairs_at
        if not 0 <= t < total:
            return None
        flight = self.risers * STEP_RUN
        if t < flight:
            index = int(t / STEP_RUN)
            return ((index + 0.5) * STEP_RUN, STEP_RUN, (index + 1) * STEP_RISE)
        return ((flight + total) * 0.5, total - flight, self.risers * STEP_RISE)

    def surface(self, scene, s, side=0.0):
        p, yaw = self.route.sample(s, side)
        z = self.ground(*p) + 0.06
        tread = self.tread(s)
        if tread and -2.02 <= side <= self.inner_edge:
            z = self.stair_base + tread[2]
        return [*p, z], yaw

    def fixtures(self, scene):
        out = []
        for i, (kind, s, side, length, width, height, *ids) in enumerate(
            self.course["furniture"]
        ):
            p, yaw = self.surface(scene, s, side)
            out.append(
                dict(
                    id=ids[0] if ids else "F-%02d" % i,
                    kind=kind,
                    station=s,
                    side=side,
                    position=p,
                    yaw=yaw,
                    length=length,
                    width=width,
                    height=height,
                )
            )
        flight = self.risers * STEP_RUN
        landing = self.plaza_exit - self.stairs_at - flight
        centers = [(i + 0.5) * STEP_RUN for i in range(self.risers)]
        for i, x in enumerate(centers + [flight + landing * 0.5]):
            s = self.stairs_at + x
            p, yaw = self.route.sample(s, (self.inner_edge - 2.02) / 2)
            _, length, rise = self.tread(s)
            bottom = (
                min(
                    self.stair_base,
                    *(
                        self.ground(*self.route.sample(s + dx, lane)[0])
                        for dx in (-length / 2, 0, length / 2)
                        for lane in (-2.02, self.inner_edge)
                    ),
                )
                - 0.12
            )
            out.append(
                dict(
                    id="T-%02d" % i,
                    kind="step",
                    station=s,
                    position=[*p, bottom],
                    yaw=yaw,
                    length=length,
                    width=2.02 + self.inner_edge,
                    height=self.stair_base + rise - bottom,
                    rails=[-1],
                    landing=i == self.risers,
                )
            )
        return out
