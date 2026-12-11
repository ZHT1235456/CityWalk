"""Build a small attributed OSM extract, a pedestrian graph and a local DEM."""

from collections import defaultdict
from io import BytesIO
import json
import math
from pathlib import Path
import re

import numpy as np
from PIL import Image
import requests
from shapely.geometry import Polygon, LineString, box
from shapely.ops import linemerge
from shapely.validation import make_valid

ROOT = Path(__file__).resolve().parents[1]

CACHE = ROOT / ".cache/source"
DEST = ROOT / "public/assets/city"
BBOX = "114.0513,22.5388,114.0653,22.5557"
ORIGIN = [114.0555, 22.5471]
BOUNDS = [-420, -555, 660, 660]
CLIP = box(*BOUNDS)
PHI = math.radians(ORIGIN[1])
A, E2 = 6378137.0, 0.00669437999014
RN = A / math.sqrt(1 - E2 * math.sin(PHI) ** 2)
RM = A * (1 - E2) / (1 - E2 * math.sin(PHI) ** 2) ** 1.5
SCALE = [math.pi / 180 * RN * math.cos(PHI), math.pi / 180 * RM]
WALK = {
    "footway",
    "pedestrian",
    "path",
    "cycleway",
    "steps",
    "living_street",
    "crossing",
}
WIDTH = {
    "primary": 12,
    "secondary": 10,
    "tertiary": 8,
    "residential": 6,
    "service": 4.5,
    "footway": 3.2,
    "path": 2.7,
    "steps": 3.5,
    "pedestrian": 8,
    "cycleway": 3.6,
}


def xy(lon, lat):
    return [
        round((lon - ORIGIN[0]) * SCALE[0], 2),
        round((lat - ORIGIN[1]) * SCALE[1], 2),
    ]


def points(coords):
    return [[round(x, 2), round(y, 2)] for x, y in coords]


def parts(geom, kind):
    if geom.geom_type == kind:
        yield geom
    elif hasattr(geom, "geoms"):
        for part in geom.geoms:
            yield from parts(part, kind)


def numeric(value, default):
    match = re.match(r"^[0-9]+(?:\.[0-9]+)?", str(value or ""))
    return float(match.group()) if match else default


def fetch(url, path):
    if not path.exists():
        result = requests.get(
            url,
            headers={"User-Agent": "CityWalk/0.2 (offline map preparation)"},
            timeout=45,
        )
        result.raise_for_status()
        path.write_bytes(result.content)
    return path.read_bytes()


def dem():
    # Terrarium RGB encodes elevation in meters. Sample a continuous bilinear grid.
    z, step = 13, 15
    tile_cache = {}

    def pixel(x, y):
        tile = x // 256, y // 256
        if tile not in tile_cache:
            name = f"{z}/{tile[0]}/{tile[1]}.png"
            data = fetch(
                "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/" + name,
                CACHE / name.replace("/", "-"),
            )
            tile_cache[tile] = np.asarray(
                Image.open(BytesIO(data)).convert("RGB"), dtype=np.float32
            )
        r, g, b = tile_cache[tile][y % 256, x % 256]
        return float(r * 256 + g + b / 256 - 32768)

    def sample(e, n):
        lon, lat = ORIGIN[0] + e / SCALE[0], ORIGIN[1] + n / SCALE[1]
        x = (lon + 180) / 360 * 2**z * 256 - 0.5
        y = (
            1 - math.asinh(math.tan(math.radians(lat))) / math.pi
        ) / 2 * 2**z * 256 - 0.5
        i, j = math.floor(x), math.floor(y)
        u, v = x - i, y - j
        return (1 - v) * ((1 - u) * pixel(i, j) + u * pixel(i + 1, j)) + v * (
            (1 - u) * pixel(i, j + 1) + u * pixel(i + 1, j + 1)
        )

    x0, y0, x1, y1 = BOUNDS
    cols, rows = math.ceil((x1 - x0) / step) + 1, math.ceil((y1 - y0) / step) + 1
    origin = sample(0, 0)
    values = [
        round(sample(x0 + c * step, y0 + r * step) - origin, 2)
        for r in range(rows)
        for c in range(cols)
    ]
    return dict(
        x=x0,
        y=y0,
        step=step,
        cols=cols,
        rows=rows,
        originAltitude=round(origin, 2),
        values=values,
    )


def build():
    from prepare_circuit import build as build_circuit

    DEST.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    osm = json.loads(
        fetch(
            "https://api.openstreetmap.org/api/0.6/map.json?bbox=" + BBOX,
            CACHE / "futian.osm.json",
        )
    )
    items = osm["elements"]
    nodes = {e["id"]: xy(e["lon"], e["lat"]) for e in items if e["type"] == "node"}
    ways = {e["id"]: e for e in items if e["type"] == "way"}
    buildings, land, roads, fixtures = [], [], [], []
    graph_nodes, graph_edges = {}, []

    def coordinates(way):
        return [nodes[i] for i in way["nodes"] if i in nodes]

    def area(tags, polygon, ident):
        if polygon.is_empty:
            return
        if (
            tags.get("location") == "underground"
            or (tags.get("building") and tags.get("layer") == "-1")
            or (
                tags.get("building:levels") == "0"
                and tags.get("building:levels:underground")
            )
        ):
            return
        building = tags.get("building") or tags.get("building:part")
        use = (
            tags.get("natural")
            or tags.get("leisure")
            or tags.get("landuse")
            or tags.get("highway")
        )
        if not building and use not in {
            "grass",
            "wood",
            "park",
            "garden",
            "water",
            "forest",
            "flowerbed",
            "meadow",
            "pitch",
            "pedestrian",
            "playground",
        }:
            return
        for poly in parts(make_valid(polygon).intersection(CLIP), "Polygon"):
            if poly.area < 4:
                continue
            poly = poly.simplify(0.12, preserve_topology=True)
            obj = dict(
                id=ident,
                name=tags.get("name", ""),
                ring=points(poly.exterior.coords)[:-1],
                holes=[points(h.coords)[:-1] for h in poly.interiors],
                kind=building or use,
            )
            if building:
                default = (
                    42
                    if obj["name"] == "市民中心"
                    else (
                        48
                        if building
                        in ("office", "apartments", "commercial", "residential")
                        else 14
                    )
                )
                levels = numeric(tags.get("building:levels"), 0)
                height = numeric(tags.get("height"), levels * 3.4 or default)
                obj.update(
                    height=round(height, 2),
                    base=numeric(tags.get("min_height"), 0),
                    color=tags.get("building:colour"),
                    roof=tags.get("roof:colour"),
                    part="building:part" in tags,
                    outline=ident == "r10837975",
                    heightSource="osm"
                    if tags.get("height")
                    else "levels"
                    if levels
                    else "estimated",
                )
                buildings.append(obj)
            else:
                land.append(obj)

    used = set()
    for rel in (
        e
        for e in items
        if e["type"] == "relation" and e.get("tags", {}).get("type") == "multipolygon"
    ):
        t = rel["tags"]
        if not any(k in t for k in ("building", "landuse", "leisure", "natural")):
            continue
        rings = defaultdict(list)
        for m in rel["members"]:
            if m["type"] == "way" and m["ref"] in ways:
                coords = coordinates(ways[m["ref"]])
                if len(coords) > 1:
                    rings[m.get("role") or "outer"].append(coords)
        if not rings["outer"]:
            continue
        outs = [
            ring
            for ring in parts(linemerge(rings["outer"]), "LineString")
            if ring.is_ring
        ]
        ins = (
            [
                ring
                for ring in parts(linemerge(rings["inner"]), "LineString")
                if ring.is_ring
            ]
            if rings["inner"]
            else []
        )
        if not outs:
            continue
        for line in outs:
            p = Polygon(line)
            holes = [h.coords for h in ins if p.covers(h)]
            area(t, Polygon(line, holes), f"r{rel['id']}")
        used.update(
            m["ref"]
            for m in rel["members"]
            if m["type"] == "way" and m.get("role") == "outer"
        )
    for k, w in ways.items():
        t = w.get("tags", {})
        coords = coordinates(w)
        if len(coords) < 2:
            continue
        if k not in used and len(coords) > 3 and coords[0] == coords[-1]:
            area(t, Polygon(coords), f"w{k}")
        highway = t.get("highway")
        if (
            not highway
            or t.get("area") == "yes"
            or t.get("tunnel") in ("yes", "building_passage")
            or t.get("indoor") == "yes"
            or t.get("location") == "underground"
            or str(t.get("level", "")).startswith("-")
        ):
            continue
        for line in parts(LineString(coords).intersection(CLIP), "LineString"):
            roads.append(
                dict(
                    id=k,
                    kind=highway,
                    name=t.get("name", ""),
                    width=numeric(t.get("width"), WIDTH.get(highway, 6)),
                    p=points(line.coords),
                    bridge=t.get("bridge") == "yes",
                )
            )
        if highway in WALK and t.get("access") not in ("private", "no"):
            for a, b in zip(w["nodes"], w["nodes"][1:]):
                if a not in nodes or b not in nodes:
                    continue
                if all(
                    BOUNDS[0] <= p[0] <= BOUNDS[2] and BOUNDS[1] <= p[1] <= BOUNDS[3]
                    for p in (nodes[a], nodes[b])
                ):
                    graph_nodes[a] = nodes[a]
                    graph_nodes[b] = nodes[b]
                    graph_edges.append([a, b])
    for e in items:
        if e["type"] != "node":
            continue
        t = e.get("tags", {})
        kind = t.get("highway") or t.get("natural") or t.get("amenity")
        if kind in ("traffic_signals", "street_lamp", "tree", "bench", "crossing"):
            p = nodes[e["id"]]
            if BOUNDS[0] < p[0] < BOUNDS[2] and BOUNDS[1] < p[1] < BOUNDS[3]:
                fixtures.append(dict(kind=kind, p=p))
    terrain = dem()
    base = dict(origin=ORIGIN, metersPerDegree=SCALE, bounds=BOUNDS, dem=terrain)
    world = dict(
        **base,
        buildings=buildings,
        land=land,
        roads=roads,
        fixtures=fixtures,
        attribution="© OpenStreetMap contributors · ODbL | Elevation tiles • Mapzen / AWS Open Data",
        osmTimestamp=osm.get("osm3s", {}).get("timestamp_osm_base")
        or max(e.get("timestamp", "") for e in items),
    )
    for group in (buildings, roads, land):
        for item in group:
            item.pop("name", None)
    world.pop("origin", None)
    world.pop("metersPerDegree", None)
    (DEST / "district.json").write_text(
        json.dumps(world, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    graph = dict(nodes=graph_nodes, edges=graph_edges)
    (CACHE / "mission.json").write_text(
        json.dumps(graph, separators=(",", ":")), encoding="utf-8"
    )
    build_circuit()
    print(
        f"{len(buildings)} building footprints, {len(roads)} roads and {len(graph_nodes)} walk nodes"
    )


if __name__ == "__main__":
    build()
