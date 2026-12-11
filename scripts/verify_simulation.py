"""Run the actual visual collision layout through two continuous laps and sensor controls."""

import argparse
import json
import math
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.engine import Engine  # noqa: E402
from backend.locomotion import body_basis, leg_chain, transform  # noqa: E402
from backend.navigation import pedestrian_solid  # noqa: E402
from backend.sensing import BODY_RADIUS, SHOE_RADIUS, Solid, observe, swept_clearance  # noqa: E402


def read(path):
    return json.loads(Path(path).read_bytes())


def check_turn(engine):
    engine.command({"type": "reset"})
    old_side = old_speed = 0.0
    yaw_errors, foot_errors, slides, accelerations = [], [], [], []
    all_yaw, all_feet, stopping = [], [], []

    def angle(a, b):
        return math.degrees(abs(math.atan2(math.sin(a - b), math.cos(a - b))))

    while engine.time < 75:
        before = engine.pose
        engine.step()
        speed = (engine.side - old_side) / 0.1
        (stopping if engine.level == "STOP" else accelerations).append(
            abs(speed - old_speed) / 0.1
        )
        old_side, old_speed = engine.side, speed
        if abs(speed) < 0.22:
            continue
        heading = math.atan2(engine.velocity[1], engine.velocity[0])
        slip_angle = angle(engine.yaw, heading)
        all_yaw.append(slip_angle)
        # During a slow sideways yield the trunk may intentionally face
        # ahead. Measure ordinary walking separately and report both samples.
        walking = engine.speed >= 0.52
        if walking:
            yaw_errors.append(slip_angle)
        for a, b in zip(before["feet"], engine.pose["feet"]):
            if b["contact"]:
                pose = engine.pose
                chain = engine.model["legs"][b["foot"]]
                joints = [pose["jointStates"][j["name"]] for j in chain[:-1]]
                _, basis, _ = leg_chain(chain, joints)
                forward = transform(body_basis(*pose["rotation"]), basis[0])
                shoe_angle = angle(math.atan2(forward[1], forward[0]), heading)
                all_feet.append(shoe_angle)
                if walking:
                    foot_errors.append(shoe_angle)
                if a["support"] == b["support"] == "flat":
                    slides.append(1000 * math.dist(a["position"], b["position"]))
    metrics = dict(
        frames=len(yaw_errors),
        bodyMeanDeg=statistics.mean(yaw_errors),
        footMeanDeg=statistics.mean(foot_errors),
        flatFootMm=max(slides),
        peakLateralAccel=max(accelerations),
        allFrames=len(all_yaw),
        allBodyMeanDeg=statistics.mean(all_yaw),
        allFootMeanDeg=statistics.mean(all_feet),
        peakStopAccel=max(stopping, default=0.0),
    )
    assert (
        metrics["frames"] > 35
        and metrics["bodyMeanDeg"] < 5
        and metrics["footMeanDeg"] < 14
    ), metrics
    assert metrics["peakLateralAccel"] < 1.41 and metrics["flatFootMm"] < 1, metrics
    assert metrics["allBodyMeanDeg"] < 12 and metrics["allFootMeanDeg"] < 18, metrics
    return metrics


def check_service_points(engine):
    engine.command({"type": "reset"})
    engine.command({"type": "start"})
    stops = sorted(
        (f for f in engine.fixtures if f["kind"] in ("market", "locker")),
        key=lambda f: f["station"],
    )
    report = []
    for i, stop in enumerate(stops + [stops[0]]):
        # A counter alongside a sharp bend can project into the approach path.
        for half_metre in range(-30, 31):
            _, heading = engine.route.sample(stop["station"] + half_metre * 0.5)
            turn = math.remainder(heading - stop["yaw"], math.tau)
            assert abs(turn) < math.radians(10), (stop["id"], turn)
        at = stop["station"] + (engine.route.length if i == len(stops) else 0)
        while engine.station < at - 25:
            engine.step()
        engine.dispatch("parcel" if stop["kind"] == "locker" else "groceries")
        assert engine.errand["facility"] == stop["id"]
        start = engine.time
        minimum = engine.clearance
        dock_gap = math.inf
        phases = set()
        while engine.errand["phase"] != "completed" and engine.time - start < 110:
            engine.step()
            phases.add(engine.errand["phase"])
            minimum = min(minimum, engine.clearance)
            if engine.errand["phase"] == "collecting":
                dock_gap = min(
                    dock_gap, abs(engine.side) - BODY_RADIUS - engine.world.width / 2
                )
        assert (
            phases == {"outbound", "collecting", "returning", "completed"}
            and minimum >= 0
            and 0 < dock_gap < math.inf
        ), (stop["id"], phases, minimum)
        report.append(
            dict(
                facility=stop["id"],
                station=round(engine.station, 2),
                simTime=engine.time,
                minimum=minimum,
                dockGap=dock_gap,
            )
        )
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--solids", type=Path, default=ROOT / ".cache/qa/journey-solids.json"
    )
    parser.add_argument("--laps", type=int, default=2)
    parser.add_argument(
        "--service-points",
        action="store_true",
        help="Visit all ten sites and dispatch across the lap boundary",
    )
    args = parser.parse_args()
    assets = ROOT / "public/assets"
    rows = read(args.solids)
    engine = Engine(
        dict(
            dem=read(assets / "city/district.json")["dem"],
            circuit=read(assets / "city/circuit.json"),
            solids=rows,
        ),
        read(assets / "walker.json"),
    )
    turning = check_turn(engine)
    engine.command({"type": "reset"})
    pole = Solid("example", "column", 0, 0, 0, 0.20, 0.20, 1.4)
    assert swept_clearance((-2, 0, 0), (2, 0, 0), [pole])[0] < 0
    assert swept_clearance((-2, 0, 3), (2, 0, 3), [pole])[0] == math.inf
    wall = Solid("front", "wall", 1, 0, 0, 0.25, 3.0, 2.0)
    back = Solid("behind", "pole", 2, 0, 0, 0.25, 0.25, 1.3)
    _, _, seen, _ = observe([0, 0, 0], 0, [wall, back], True, True)
    assert {s.id for s in seen} == {"front"}
    # Inject a test post into a separate engine. The public sidewalk remains clear.
    position, yaw = engine.world.surface("journey", 6)
    test_post = ["test-post", "column", *position, 0.34, 0.34, 1.04, yaw]
    blind = Engine(
        dict(engine.world.data, solids=[*rows, test_post]), read(assets / "walker.json")
    )
    blind.command(dict(type="sensor", sensor="depth", value=False))
    blind.command(dict(type="sensor", sensor="lidar", value=False))
    assert (
        not blind.frame()["perception"]["depth"]["bytes"]
        and not blind.cloud
        and not blind.returns
    )
    for _ in range(160):
        blind.step()
    assert blind.station < 6 and blind.level == "STOP" and blind.clearance >= 0
    blind.command(dict(type="sensor", sensor="depth", value=True))
    blind.command(dict(type="sensor", sensor="lidar", value=True))
    for _ in range(300):
        blind.step()
    assert blind.station > 9
    engine.command({"type": "reset"})
    engine.command({"type": "start"})
    engine.command(dict(type="sensor", sensor="depth", value=True))
    engine.command(dict(type="sensor", sensor="lidar", value=True))
    route = engine.route
    worst = math.inf
    tip_margin = math.inf
    last_station = 0.0
    last_at = 0.0
    avoided = set()
    phases = set()
    previous = engine.pose["position"]
    crossings = []
    report = 250
    max_reach = 0.0
    peak_at = None
    while engine.station < args.laps * route.length + 2.0:
        engine.step()
        f = engine.pose
        if engine.station - last_station > 1.0:
            last_station, last_at = engine.station, engine.time
        assert engine.time - last_at < 36.0, (
            engine.station,
            engine.time,
            engine.side,
            engine.blocked_by,
            engine.selected,
            engine.clearance,
        )
        worst = min(worst, engine.clearance)
        assert engine.clearance >= -0.001, (engine.station, engine.clearance)
        assert math.dist(f["position"], previous) < 0.32, (
            engine.station,
            previous,
            f["position"],
        )
        previous = f["position"]
        foot_objects = engine.nearby + [
            pedestrian_solid(a) for a in engine.actors.values()
        ]
        for foot in f["feet"]:
            phases.add(foot["support"])
            reach = (
                math.dist(foot["position"][:2], f["trackingPosition"][:2]) + SHOE_RADIUS
            )
            if reach > max_reach:
                max_reach, peak_at = (
                    reach,
                    (
                        engine.station,
                        engine.side,
                        engine.selected,
                        foot["foot"],
                        foot["support"],
                    ),
                )
            for o in foot_objects:
                if o.band(foot["position"][2] + 0.008, foot["position"][2] + 0.08):
                    tip_margin = min(
                        tip_margin, o.distance(*foot["position"][:2]) - SHOE_RADIUS
                    )
        if engine.active and engine.selected != "forward":
            avoided.add(engine.active.kind)
        if engine.station >= report:
            print(
                f"{report} m: t={engine.time:.1f}s, min clearance={worst:.3f} m",
                flush=True,
            )
            report += 250
        if engine.station // route.length > len(crossings):
            crossings.append([engine.time, engine.odometer])
    assert {"toe", "flat", "swing", "heel"} <= phases and "pedestrian" in avoided
    assert max_reach < BODY_RADIUS + 0.04 and tip_margin > 0.0, (
        max_reach,
        tip_margin,
        peak_at,
    )
    final = engine.frame()
    assert final["navigation"]["lap"] == args.laps + 1 and final["status"] == "running"
    assert len(engine.memory.voxels) <= 6000 and len(engine.events) <= 12
    engine.command({"type": "pause"})
    t = engine.time
    engine.advance()
    assert engine.time == t
    engine.command({"type": "start"})
    engine.advance()
    assert engine.time > t
    report = dict(
        colliders=len(rows),
        lap=route.length,
        turning=turning,
        simTime=t,
        travel=engine.odometer,
        minBody=worst,
        minFoot=tip_margin,
        maxFootReach=max_reach,
        avoided=sorted(avoided),
        crossings=crossings,
        maxReachAt=peak_at,
    )
    if args.service_points:
        report["servicePoints"] = check_service_points(engine)
    print(json.dumps(report, ensure_ascii=False), flush=True)
    (ROOT / ".cache/qa/journey-metrics.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8"
    )


if __name__ == "__main__":
    main()
