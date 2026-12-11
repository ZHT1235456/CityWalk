"""Describe an unexpected street contact in the robot's current body frame."""

import math
from .maneuvers import Maneuver, orientation
from .world import clamp


def start_reflex(e, azimuth, impulse, site="torso", twice=False):
    if e.maneuver and e.maneuver.kind == "reflex" and e.maneuver.phase == "waiting":
        return
    if site not in ("pelvis", "torso", "shoulder", "thigh"):
        raise ValueError("未知接触部位")
    if (
        not math.isfinite(azimuth)
        or not math.isfinite(impulse)
        or not 0 < impulse <= 75
    ):
        raise ValueError("无效碰撞条件")
    p = e.pose
    yaw = p["rotation"][2]
    c, s = math.cos(yaw), math.sin(yaw)
    dt = 0.10
    previous = e.previous_body_pose or p
    motion = e.maneuver
    if (
        motion
        and motion.parts
        and motion.phase in ("performing", "balancing", "recovering")
        and motion.elapsed >= 0.02
    ):
        dt = 0.02
        previous = motion.pose(e, motion.elapsed - dt)[0]
    vx, vy, vz = (
        [(a - b) / dt for a, b in zip(p["position"], previous["position"])]
        if previous is not p
        else e.velocity
    )
    w, x, y, z = orientation(p)
    ch, sh = math.cos(yaw / 2), math.sin(yaw / 2)
    q = [ch * w + sh * z, ch * x + sh * y, ch * y - sh * x, ch * z - sh * w]
    # Log of inverse(previous orientation) * current orientation gives body-frame rates.
    a, b, c0, d = orientation(previous)
    delta = [
        a * w + b * x + c0 * y + d * z,
        a * x - b * w - c0 * z + d * y,
        a * y + b * z - c0 * w - d * x,
        a * z - b * y + c0 * x - d * w,
    ]
    if delta[0] < 0:
        delta = [-v for v in delta]
    length = math.hypot(*delta[1:])
    scale = (
        2 * math.atan2(length, delta[0]) / (length * dt) if length > 1e-9 else 2 / dt
    )
    e.impact_serial += 1
    m = Maneuver("reflex", -e.impact_serial)
    m.collision = dict(
        azimuth=azimuth - yaw,
        impulse=impulse,
        site=site,
        twice=twice,
        height=p["baseHeight"],
        orientation=q,
        joints=p["jointStates"],
        jointRates={
            j: (v - previous["jointStates"].get(j, v)) / dt
            for j, v in p["jointStates"].items()
        },
        velocity=[
            c * vx + s * vy,
            -s * vx + c * vy,
            vz + (p["baseHeight"] - previous["baseHeight"]) / dt,
        ],
        angular=[v * scale for v in delta[1:]],
    )
    m.origin = p["position"].copy()
    m.heading = yaw
    e.maneuver = m


def detect_contact(e):
    if e.maneuver and e.maneuver.kind == "reflex" and e.maneuver.phase == "waiting":
        return
    p = e.pose["position"]
    # A prolonged overlap is one hit. A different pedestrian or a genuine re-entry can
    # interrupt a get-up, preserving the robot's current pose and body velocity.
    nearby = {
        o.id: o
        for o in e.mobile_solids
        if o.kind != "leash"
        and o.distance(*p[:2]) <= 0.34
        and o.band(p[2], p[2] + max(0.42, e.pose["baseHeight"] + 0.68))
    }
    incoming = nearby.keys() - e.contacting
    e.contacting = set(nearby)
    hits = []
    for oid in sorted(incoming):
        obj = nearby[oid]
        other = e.actors.get(oid)
        if not other:
            continue
        dx, dy = p[0] - obj.x, p[1] - obj.y
        dist = max(0.001, math.hypot(dx, dy))
        approach = (
            (other["velocity"][0] - e.velocity[0]) * dx
            + (other["velocity"][1] - e.velocity[1]) * dy
        ) / dist
        if approach > 0.35:
            hits.append(
                (
                    approach,
                    math.atan2(dy, dx),
                    "thigh" if obj.kind == "dog" else "torso",
                )
            )
    if hits:
        speed, angle, site = max(hits)
        start_reflex(e, angle, clamp(speed * 18, 5, 55), site)
