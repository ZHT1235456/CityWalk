"""Round a connected cycle in the local OSM walking graph and save a metric closed path."""

import json
import math
import sys
from bisect import bisect_right
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.world import Loop, World  # noqa: E402

NODES = [
    7241992063,
    11510347254,
    7241992064,
    7241992065,
    7241992056,
    7962005323,
    7962005324,
    7241992104,
    7241992075,
    7241992091,
    7962005199,
    7962005198,
    11510347281,
    11510347282,
    11510347283,
    11510347284,
    11510347285,
    11510347286,
    11510347287,
    11510347288,
    7241992100,
    11510347292,
    2367560934,
    7241992150,
    7314509997,
    7241992148,
    7241992099,
    7241992108,
    1933843908,
    7241992112,
    2751377834,
    7241992158,
    7241992157,
    7241992155,
    7241992156,
    7241992152,
    7241992218,
    7241992221,
    7999706461,
    7252057756,
    7999706462,
    7241992220,
    7241992219,
    7241992151,
    7241992154,
    7241992153,
    7241992160,
    7241992159,
    2751377828,
    7241992111,
    7962005203,
    7241992107,
    7241992070,
]


def build():
    path = ROOT / ".cache/source/mission.json"
    data = json.loads(path.read_bytes())
    edges = {tuple(sorted(a)) for a in data["edges"]}
    assert all(
        tuple(sorted(edge)) in edges for edge in zip(NODES, NODES[1:] + NODES[:1])
    )
    points = [data["nodes"][str(k)] for k in NODES]
    curve = []
    for i, b in enumerate(points):
        a, c = points[i - 1], points[(i + 1) % len(points)]
        dab, dbc = math.dist(a, b), math.dist(b, c)
        radius = min(1.5, dab * 0.23, dbc * 0.23)
        p = [b[k] + radius * (a[k] - b[k]) / dab for k in (0, 1)]
        q = [b[k] + radius * (c[k] - b[k]) / dbc for k in (0, 1)]
        for j in range(7):
            t = j / 6
            curve.append(
                [
                    round(
                        (1 - t) ** 2 * p[k] + 2 * t * (1 - t) * b[k] + t * t * q[k], 4
                    )
                    for k in (0, 1)
                ]
            )
    # Start on the straight, with continuous tangent and clearance on either side of the lap seam.
    start = [(curve[6][k] + curve[7][k]) * 0.5 for k in (0, 1)]
    curve = [start, *curve[7:], *curve[:7], start]
    # Start just west of the pedestrian arcade. Keep the OSM street centreline
    # for the continuous public sidewalk, including the route past the steps.
    original = Loop(curve)
    origin = 1790.0
    seam = original.sample(origin)[0]
    cut = bisect_right(original.stations, origin)
    street = [seam, *original.points[cut:-1], *original.points[:cut], seam]
    base = Loop(street)
    start, end, taper, setback = 55, 190, 15, 4.68
    entry = 99
    samples = sorted(set(base.stations + list(range(start, end + 1))))
    path, distances = [], []
    for s in samples:
        t = max(0.0, min(1.0, (s - start) / taper, (end - s) / taper))
        side = setback * t * t * (3 - 2 * t)
        xy, _ = base.sample(s, side)
        point = [round(v, 4) for v in xy]
        distances.append(distances[-1] + math.dist(point, path[-1]) if path else 0.0)
        path.append(point)

    def route_station(s):
        i = min(len(samples) - 2, bisect_right(samples, s) - 1)
        t = (s - samples[i]) / (samples[i + 1] - samples[i])
        return distances[i] + t * (distances[i + 1] - distances[i])

    root = ROOT / "public/assets/city"
    district = json.loads((root / "district.json").read_bytes())
    result = dict(
        path=path,
        sidewalk=street,
        width=4.6,
        stairsAt=round(route_station(entry), 4),
        forecourt=dict(
            start=start,
            end=end,
            taper=taper,
            setback=setback,
            paving=5.03,
            innerEdge=2.53,
            risers=5,
        ),
        sections=[
            [0, "社区街口"],
            [70, "沿街底商"],
            [225, "社区步道"],
            [575, "街角广场"],
            [1100, "公园外环"],
            [1550, "绿地回廊"],
        ],
        furniture=[],
        serviceBays=[],
    )
    world = World(dict(dem=district["dem"], circuit=result))
    # Retain the facility IDs when relocating the sidewalk's seam; recordings
    # refer to them. A customer and the extended tray both fit in each recess.
    for kind, stations, direction, length, width, height, first_id in (
        ("locker", (20, 429, 904, 1370, 1808), -1, 1.42, 0.76, 1.69, 8),
        ("market", (37, 472, 948, 1438, 1827), 1, 1.96, 1.04, 2.08, 13),
    ):
        for i, old in enumerate(stations):
            at = (old - origin) % base.length
            # On the narrow road beside the second locker, the recess is on the building side.
            bank = 1 if kind == "locker" and i == 1 else direction
            side = bank * (3.86 + width / 2)
            result["furniture"].append(
                [
                    kind,
                    round(route_station(at), 4),
                    side,
                    length,
                    width,
                    height,
                    f"F-{first_id + i:02}",
                ]
            )
            result["serviceBays"].append(
                dict(
                    station=round(at, 4),
                    side=bank,
                    depth=round(abs(side) + width / 2 + 0.13 - 2.3, 3),
                )
            )
    result["furniture"].append(["rest", 11.5, 3.72, 3.36, 2.16, 1.02, "F-18"])
    result["serviceBays"].append(dict(station=11.5, side=1, depth=2.63))

    # The south wall of the mapped wing runs for 97 m. Its middle entrance
    # faces the existing pedestrian approach. Doors, sills and the forecourt
    # all take their elevations from the same terrain.
    building = next(b for b in district["buildings"] if b["id"] == "w183019559")
    edge = 2
    a, b = building["ring"][edge + 1], building["ring"][edge]
    span = math.dist(a, b)
    dx, dy = (b[0] - a[0]) / span, (b[1] - a[1]) / span
    pattern = [
        ("produce", "果蔬", 9, 0.70),
        ("bakery", "面包坊", 11.5, 0.30),
        ("florist", "花房", 12, 0.72),
        ("books", "书报", 9, 0.31),
        ("lobby", "公共门厅", 11.5, 0.5),
        ("tailor", "衣物修补", 8, 0.73),
        ("barber", "理发", 10, 0.32),
        ("cafe", "咖啡", 15, 0.66),
        ("pharmacy", "药房", 11.3, 0.32),
    ]
    bays, u = [], 0.0
    for use, label, nominal, door in pattern:
        width = span * nominal / sum(row[2] for row in pattern)
        d = u + width * door
        x, y = a[0] + dx * d, a[1] + dy * d
        # The street is straight throughout this wall; project the door onto it.
        center, yaw = base.sample(entry)
        station = (
            entry + (x - center[0]) * math.cos(yaw) + (y - center[1]) * math.sin(yaw)
        )
        tread = world.tread(route_station(station))
        floor = (
            world.stair_base + tread[2]
            if tread
            else world.ground(x + 0.05 * dy, y - 0.05 * dx) + 0.057
        )
        bays.append(
            dict(
                use=use,
                label=label,
                width=round(width, 5),
                door=door,
                floor=round(floor, 4),
            )
        )
        u += width
    result["frontage"] = dict(
        building=building["id"],
        edge=edge,
        bays=bays,
        lintel=round(max(q["floor"] for q in bays) + 3.95, 3),
    )
    (root / "circuit.json").write_text(
        json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    print(f"{world.route.length:.2f} m per lap, {span:.2f} m of building frontage")


if __name__ == "__main__":
    build()
