"""Route-following with ray-observed solids and an independent swept-volume guard."""

import math
from .world import clamp
from .sensing import BUFFER, Solid, swept_clearance


def fixture_rows(fixtures):
    rows = []
    for f in fixtures:
        x, n, z = f["position"]
        yaw = f["yaw"]
        width, length, height = f["width"], f["length"], f["height"]

        def part(suffix, side, base, span, depth, rise):
            rows.append(
                [
                    f["id"] + suffix,
                    f["kind"],
                    x - side * math.sin(yaw),
                    n + side * math.cos(yaw),
                    z + base,
                    span,
                    depth,
                    rise,
                    yaw,
                ]
            )

        if f["kind"] == "step":
            for sign in f.get("rails", (-1, 1)):
                part(
                    str(sign),
                    sign * (width * 0.5 + 0.075),
                    height - 0.03,
                    length + 0.055,
                    0.15,
                    1.02,
                )
        elif f["kind"] == "lintel":
            for sign in (-1, 1):
                part(
                    str(sign), sign * (width * 0.5 + 0.073), 0.0, length, 0.184, height
                )
            part("beam", 0.0, height, length, width + 0.23, 0.105)
        elif f["kind"] == "arcade":
            part("", 0.0, -1.32, length, width, height + 1.32)
        else:
            part("", 0.0, 0.0, length, width, height)
    return rows


def pedestrian_solid(person, t=0.0):
    x, y, z = person["position"]
    vx, vy = person["velocity"][:2]
    kind = person.get("kind", "pedestrian")
    if kind == "dog":
        size = (0.92, 0.38, 0.62)
    elif kind == "leash":
        size = (person["length"], 0.18, 0.81)
    else:
        size = (0.53, 0.54, 1.83)
    return Solid(
        person["id"], kind, x + vx * t, y + vy * t, z, *size, person.get("yaw", 0.0)
    )


def lateral_motion(side, velocity, goal, seconds):
    """The planner and the executed pelvis use the same bounded lateral acceleration."""
    while seconds > 1e-7:
        dt = min(0.1, seconds)
        error = goal - side
        desired = clamp(1.72 * error, -0.70, 0.70)
        next_velocity = velocity + clamp(desired - velocity, -1.40 * dt, 1.40 * dt)
        advance = (velocity + next_velocity) * 0.5 * dt
        if advance * error > 0 and abs(advance) > abs(error):
            side, velocity = goal, 0.0
        else:
            side, velocity = side + advance, next_velocity
        seconds -= dt
    return side, velocity


def choose(
    world,
    scene,
    s,
    side,
    pace,
    seen,
    people,
    risks,
    last,
    proposed,
    lateral_speed=0.0,
    preferred=0.0,
):
    options = []
    walking_on_steps = world.tread(s) or world.tread(s + 2)
    reach = 1.23 if walking_on_steps else 1.55
    targets = [
        ("forward", 0.0),
        ("left", 0.96),
        ("right", -0.96),
        ("left_far", reach),
        ("right_far", -reach),
    ]
    if abs(preferred) > 0.05:
        targets.append(("errand", preferred))
    # The learned offset is relative to the camera. Project into route coordinates.
    for i, offset in enumerate(proposed):
        candidate = clamp(side + offset, -reach, reach)
        if all(abs(candidate - existing) > 0.12 for _, existing in targets):
            targets.append((f"vision_{i}", candidate))
    for name, target in targets:
        cost = (
            (3.0 if preferred else 0.20) * abs(target - preferred)
            + 0.08 * abs(side - target)
            + (0.12 if name != last else 0.0)
        )
        pace_i = pace * (1 - 0.14 * min(1.0, abs(target - side)))
        if risks[1] > 0.45 and abs(target) < 0.1:
            pace_i *= 0.83
        path = []
        minimum = math.inf
        hit = None
        lane, lane_speed = side, lateral_speed
        for j in range(10):
            t = j * 0.5
            if j:
                lane, lane_speed = lateral_motion(lane, lane_speed, target, 0.5)
            p, _ = world.surface(scene, s + pace_i * t, lane)
            if path:
                d, obj = swept_clearance(path[-1], p, seen)
                if d < minimum:
                    minimum, hit = d, obj
                for a in people:
                    moving = pedestrian_solid(a, t - 0.25)
                    # Mid-interval mover expanded by half its possible travel.
                    margin, _ = swept_clearance(path[-1], p, [moving])
                    margin -= 0.25 * math.hypot(*a["velocity"][:2])
                    if margin < minimum:
                        minimum, hit = margin, moving
            path.append(p)
        uncertainty = risks[2 if target > 0 else 0 if target < 0 else 1]
        cost += 0.18 * uncertainty + max(0.0, 0.35 - minimum) * 3.0
        safe = minimum >= BUFFER
        options.append(
            dict(
                id=name,
                side=target,
                speed=pace_i,
                cost=cost,
                margin=minimum,
                safe=safe,
                hit=hit,
                risk=clamp((0.48 - minimum) / 0.64, 0.0, 1.0),
                path=path,
            )
        )
    valid = [c for c in options if c["safe"]]
    if valid:
        return min(valid, key=lambda c: c["cost"]), options
    # Slow down and use the existing clear near-field corridor to gain lateral space.
    for c in sorted(options, key=lambda v: -v["margin"]):
        lane, lane_speed = side, lateral_speed
        short = [world.surface(scene, s, lane)[0]]
        for j in range(1, 4):
            lane, lane_speed = lateral_motion(lane, lane_speed, c["side"], 0.5)
            short.append(world.surface(scene, s + 0.18 * j, lane)[0])
        occupants = seen + [pedestrian_solid(a) for a in people]
        margin = min(
            swept_clearance(a, b, occupants)[0] for a, b in zip(short, short[1:])
        )
        if margin > BUFFER and abs(c["side"] - side) > 0.08:
            c.update(speed=0.36, path=short)
            return c, options
    # After a guarded stop close to a fixed object, even a short forward step
    # can be obstructed. Check a lateral escape and a clear way ahead of it.
    barrier = options[0]["hit"]
    if barrier and any(obj.id == barrier.id for obj in seen):
        start = world.surface(scene, s, side)[0]
        for name, target in sorted(
            (("sidestep_left", reach), ("sidestep_right", -reach)),
            key=lambda item: abs(item[1] - side),
        ):
            if abs(target - side) < 0.30:
                continue
            lane, speed = side, lateral_speed
            path = [start]
            margin = math.inf
            for j in range(1, 7):
                lane, speed = lateral_motion(lane, speed, target, 0.5)
                p = world.surface(scene, s, lane)[0]
                gap, _ = swept_clearance(path[-1], p, seen)
                for actor in people:
                    gap_to_actor, _ = swept_clearance(
                        path[-1], p, [pedestrian_solid(actor, 0.5 * j - 0.25)]
                    )
                    gap = min(
                        gap, gap_to_actor - 0.25 * math.hypot(*actor["velocity"][:2])
                    )
                margin = min(margin, gap)
                path.append(p)
            ahead = world.surface(scene, s + 0.8, lane)[0]
            if margin >= BUFFER and swept_clearance(path[-1], ahead, seen)[0] >= BUFFER:
                c = dict(
                    id=name,
                    side=target,
                    speed=0.0,
                    margin=margin,
                    safe=True,
                    hit=barrier,
                    risk=0.7,
                    path=path,
                )
                return c, options + [c]
    wait = dict(
        id="wait",
        side=side,
        speed=0.0,
        risk=1.0,
        safe=True,
        margin=0.0,
        hit=None,
        path=[world.surface(scene, s, side)[0]] * 2,
    )
    return wait, options + [wait]
