"""Replaceable simulation adapters. All inputs and outputs are in metric ENU."""

import math
from typing import Protocol

from .world import clamp


class SocialAdapter(Protocol):
    def predict(self, observations, horizon): ...
    def choose(self, route, station, offset, speed, observations): ...


class TraversalAdapter(Protocol):
    def choose(self, obstacle): ...


class GeometryGuard:
    radius = 0.49
    warning = 0.94

    @staticmethod
    def closest(relative_position, relative_velocity, horizon):
        vx, vy = relative_velocity
        x, y = relative_position
        t = clamp(-(x * vx + y * vy) / max(1e-9, vx * vx + vy * vy), 0.0, horizon)
        return math.hypot(x + t * vx, y + t * vy), t

    def assess(self, xy, velocity, pedestrians, horizon):
        distance, predicted, zone = math.inf, math.inf, None
        for p in pedestrians:
            dx, dy = p["position"][0] - xy[0], p["position"][1] - xy[1]
            distance = min(distance, math.hypot(dx, dy))
            closest, t = self.closest(
                (dx, dy),
                (p["velocity"][0] - velocity[0], p["velocity"][1] - velocity[1]),
                horizon,
            )
            if closest < predicted:
                predicted = closest
                zone = [xy[0] + velocity[0] * t, xy[1] + velocity[1] * t]
        return distance, predicted, zone


class ConstantVelocitySocial:
    def __init__(self, guard):
        self.guard = guard

    def predict(self, observations, horizon=3.0):
        for p in observations:
            x, y, z = p["position"]
            vx, vy = p["velocity"][:2]
            p["prediction"] = [
                [x + vx * horizon * i / 4, y + vy * horizon * i / 4, z]
                for i in range(1, 5)
            ]
        return observations

    def choose(self, route, station, offset, speed, observations):
        xy, yaw = route.sample(station, offset)
        ux, uy = math.cos(yaw), math.sin(yaw)
        choices = []
        for name, pace, side, effort in [
            ("forward", speed, 0.0, 0.0),
            ("slow", speed * 0.43, 0.0, 0.19),
            ("left", speed * 0.74, 1.05, 0.25),
            ("right", speed * 0.74, -1.05, 0.25),
            ("wait", 0.0, offset, 0.47),
        ]:
            lateral = clamp((side - offset) * 1.25, -0.65, 0.65)
            velocity = [ux * pace - uy * lateral, uy * pace + ux * lateral]
            _, clearance, _ = self.guard.assess(xy, velocity, observations, 2.8)
            risk = clamp((1.32 - clearance) / 1.32, 0.0, 1.0)
            cost = effort + 5 * risk + (0.8 if clearance < self.guard.radius else 0.0)
            path = [
                route.sample(
                    station + pace * t,
                    offset + clamp(side - offset, -0.65 * t, 0.65 * t),
                )[0]
                for t in (0, 0.65, 1.3, 2.0, 2.8)
            ]
            choices.append(
                dict(id=name, speed=pace, side=side, risk=risk, cost=cost, path=path)
            )
        return min(choices, key=lambda c: c["cost"]), choices


class ClearanceTraversal:
    def evaluate(self, obstacle):
        kind = obstacle["kind"]
        height, width = obstacle["height"], obstacle["width"]
        # Positive margins indicate that the robot envelope fits through the candidate.
        return {
            "step_over": 0.20 - height if kind in ("bar", "block") else -0.35,
            "sideways": width - 0.42 if kind == "gap" else -0.38,
            "duck": height - 1.13 if kind == "lintel" else -0.40,
            "detour": 0.48,
        }

    def choose(self, obstacle):
        return next(
            action
            for action, margin in self.evaluate(obstacle).items()
            if margin >= 0.0
        )


class FootholdAdapter(Protocol):
    def targets(self, world, scene, station, side, phase, stride): ...


class TerrainFootholds:
    def targets(self, world, scene, station, side, phase, stride):
        from .walking import Footsteps

        return self.targets_planned(
            world, scene, station, side, phase, stride, Footsteps(world, scene)
        )

    def targets_planned(self, world, scene, station, side, phase, stride, steps):
        first = "R" if phase % 1 < 0.5 else "L"
        targets = []
        for foot in (first, "R" if first == "L" else "L"):
            plant, following = steps.pair(foot, phase, station, side, stride)
            rise = abs(following.position[2] - plant.position[2])
            targets.append(
                dict(
                    foot=foot,
                    position=list(following.position),
                    confidence=clamp(0.98 - rise * 0.65, 0.43, 0.99),
                    safe=rise < 0.21,
                    stepHeight=rise,
                )
            )
        return targets
