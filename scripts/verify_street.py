"""Check the raised shop frontage and the dog lead in real rendered simulation frames."""

import base64
import json
import math
import sys
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO
from statistics import median

from PIL import Image
from playwright.sync_api import sync_playwright
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union
from verify_scene import QA, ROOT, QuietFiles

sys.path.insert(0, str(ROOT))
from backend.engine import Engine
from backend.navigation import pedestrian_solid
from backend.sensing import swept_clearance


def check_public_space(sim, district):
    world = sim.world
    frontage = world.course["frontage"]
    block = next(b for b in district["buildings"] if b["id"] == frontage["building"])
    i = frontage["edge"]
    wall = LineString([block["ring"][(i + 1) % len(block["ring"])], block["ring"][i]])
    assert abs(sum(b["width"] for b in frontage["bays"]) - wall.length) < 0.001
    doors = 0.0
    for b in frontage["bays"]:
        if b["use"] == "lobby":
            lobby = wall.interpolate(doors + b["width"] * b["door"])
        doors += b["width"]
    approaches = [
        LineString(r["p"])
        for r in district["roads"]
        if r["kind"] == "pedestrian" and len(r["p"]) > 1
    ]
    assert min(line.distance(lobby) for line in approaches) < 1.0
    # Test the continuous swept width, including turns, against all fixed
    # solids read from the rendered city. Rails and service equipment are included.
    margin = math.inf
    for start, end in zip(world.street.stations, world.street.stations[1:]):
        count = max(1, math.ceil((end - start) / 0.45))
        previous = None
        for j in range(count + 1):
            xy, _ = world.street.sample(start + (end - start) * j / count)
            p = [*xy, world.ground(*xy) + 0.057]
            if previous:
                fixed = sim.index.near(p, 4) + sim.stair_sensors.near(p, 4)
                gap, _ = swept_clearance(previous, p, fixed, radius=0, height=2.2)
                margin = min(margin, gap)
            previous = p
    assert margin >= world.width / 2, margin
    traffic = unary_union(
        [
            LineString(r["p"]).buffer(r["width"] / 2, cap_style=2)
            for r in district["roads"]
            if len(r["p"]) > 1
            and r["kind"]
            not in {
                "pedestrian",
                "footway",
                "path",
                "living_street",
                "steps",
                "crossing",
                "cycleway",
            }
        ]
    )
    for bay in world.course["serviceBays"]:
        previous = None
        for k in range(-28, 29):
            offset = k / 2
            t = min(1, (14 - abs(offset)) / 6)
            width = world.width / 2
            end = width + bay["depth"] * t * t * (3 - 2 * t)
            section = [
                world.street.sample(bay["station"] + offset, bay["side"] * v)[0]
                for v in (width, end)
            ]
            if previous:
                assert (
                    Polygon(previous + section[::-1])
                    .buffer(0)
                    .intersection(traffic)
                    .area
                    < 0.001
                ), bay
            previous = section
    for f in sim.fixtures:
        if f["kind"] in ("locker", "market"):
            edge = abs(f["side"]) - f["width"] / 2
            assert (
                edge - 0.842 - 0.64 > world.width / 2 and edge - 0.55 > world.width / 2
            )
    return dict(
        width=world.width,
        centreToSolid=margin,
        wallLength=wall.length,
        doors=len(frontage["bays"]),
        fixedTestObstacles=sum(
            f["kind"] in ("bollard", "lintel", "block", "gap", "bar")
            for f in sim.fixtures
        ),
    )


def check():
    def read(path):
        return json.loads((ROOT / path).read_bytes())

    district = read("public/assets/city/district.json")
    sim = Engine(
        dict(
            dem=district["dem"],
            circuit=read("public/assets/city/circuit.json"),
            solids=read(".cache/qa/journey-solids.json"),
        ),
        read("public/assets/walker.json"),
    )
    world = sim.world
    steps = [f for f in sim.fixtures if f["kind"] == "step"]
    assert len(steps) == world.risers + 1 and all(f["rails"] == [-1] for f in steps)
    last = steps[-1]
    space = check_public_space(sim, district)
    assert space["fixedTestObstacles"] == 0 and not any(
        f["kind"] == "arcade" for f in sim.fixtures
    )
    assert last["landing"] and last["length"] > 10
    assert abs(last["height"] + last["position"][2] - world.floor) < 1e-6
    assert (
        abs(world.surface("journey", world.plaza_exit + 0.01)[0][2] - world.floor)
        < 0.005
    )
    assert (
        abs(
            world.surface(
                "journey", world.stairs_at + 2.1, -world.course["forecourt"]["setback"]
            )[0][2]
            - world.floor
        )
        > 0.4
    )
    detected = set()
    min_ranges = {}
    counts = []
    footfall = None
    for _ in range(2050):
        sim.step()
        for o in sim.returns:
            if o.kind in ("dog", "leash", "pedestrian"):
                detected.add(o.kind)
        if sim.tick_id % 10 == 0:
            counts.append(sum(a["kind"] == "pedestrian" for a in sim.actors.values()))
        base, _ = world.surface("journey", sim.station, sim.side)
        for a in sim.actors.values():
            if a["kind"] not in ("dog", "leash"):
                continue
            s = pedestrian_solid(a)
            if s.band(base[2], base[2] + 1.6):
                d = s.distance(*base[:2]) - 0.64
                min_ranges[s.kind] = min(d, min_ranges.get(s.kind, 1000))
        if footfall is None and sim.station > world.stairs_at + 0.85:
            footfall = sim.time
    assert (
        detected == {"pedestrian", "dog", "leash"} and min(min_ranges.values()) >= 0.08
    ), (detected, min_ranges)
    assert min(counts) >= 5 and footfall
    # Compare equal-radius neighbourhoods at the same three simulation times.
    density = {}
    for label, stations in (("shops", (90, 110, 130)), ("park", (1050, 1070, 1090))):
        samples = []
        for station in stations:
            at, _ = world.surface("journey", station)
            for second in (0, 60, 120):
                sim.street_life.reset()
                actors = sim.street_life.update(at, second, 0.1)
                samples.append(
                    sum(
                        a["kind"] == "pedestrian"
                        and math.dist(at[:2], a["position"][:2]) < 25
                        for a in actors.values()
                    )
                )
        density[label] = median(samples)
    assert density["shops"] >= density["park"] + 2, density
    metrics = dict(
        households=sum(w.role == "senior" for w in sim.street_life.walks),
        people=sum(1 + int(w.pair) for w in sim.street_life.walks),
        rangePeople=[min(counts), max(counts)],
        peopleWithin25m=density,
        nearMetres=min_ranges,
        stairsAt=world.stairs_at,
        exit=world.plaza_exit,
        passageTime=footfall,
        publicSpace=space,
    )
    server = ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(QuietFiles, directory=ROOT / "dist")
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"]
            )
            page = browser.new_page(viewport=dict(width=1320, height=745))
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "console",
                lambda m: errors.append(m.text) if m.type == "error" else None,
            )
            page.add_init_script(path=ROOT / "scripts/inspect-shell.js")
            page.add_init_script("""const Base=Worker;window.Worker=class extends Base{
              constructor(...args){super(...args);window.engine=this;this.addEventListener('message',e=>{
                if(e.data.type==='frame')window.f=e.data.data
              })}
            }""")
            page.goto(f"http://127.0.0.1:{server.server_port}")
            page.wait_for_function(
                "window.testRobot && window.f && window.testHeadCamera", timeout=120000
            )
            page.evaluate("engine.postMessage({type:'pause'})")

            def seek(t):
                page.evaluate("t=>engine.postMessage({type:'seek',value:t})", t)
                page.wait_for_function("t=>f.timestamp===t", arg=t, timeout=120000)
                page.wait_for_timeout(240)

            def capture(mode, view=None):
                result = page.evaluate(
                    """({mode,view})=>{
                  const scene=testScene, camera=testMainCamera.clone(), renderer=testRenderer;
                  const dogs=scene.getObjectByName('Walking dogs'), leads=scene.getObjectByName('Held dog leads')
                  let people=0;scene.traverse(m=>{if(m.userData.walkerFace)people+=m.count})
                  const frontage=scene.getObjectByName('Street-level shopfronts')
                  if(frontage?.getObjectByName('Shop entrances')?.children.length!==9) throw Error('Missing ground-floor entrances')
                  if(leads.count!==8*dogs.count || (mode==='dog' && !dogs.count)) throw Error('Incomplete dog and lead')
                  const eye=camera.position.clone(), aim=eye.clone()
                  if(mode==='dog'){
                    const p=f.perception.actors.find(a=>a.id==='P-0').position
                    eye.set(p[0]+2.7,p[2]+1.22,-p[1]+3.05)
                    aim.set(p[0]+.05,p[2]+.80,-p[1])
                  }else if(view){
                    eye.set(...view[0]); aim.set(...view[1]);camera.fov=58;camera.updateProjectionMatrix()
                  }else{
                    const s=f.fixtures.find(f=>f.kind==='step'), p=s.position
                    const c=Math.cos(s.yaw), n=Math.sin(s.yaw)
                    eye.set(p[0]-13*c+10*n,p[2]+2.7,-p[1]+13*n+10*c)
                    aim.set(p[0]+9*c-3*n,p[2]+3.0,-p[1]-9*n-3*c)
                    camera.fov=55;camera.updateProjectionMatrix()
                  }
                  camera.position.copy(eye);camera.lookAt(aim);camera.updateMatrixWorld()
                  testDraw(scene,camera)
                  const out=document.createElement('canvas');out.width=1016
                  out.height=Math.round(out.width*renderer.domElement.height/renderer.domElement.width)
                  out.getContext('2d').drawImage(renderer.domElement,0,0,out.width,out.height)
                  if(mode==='dog'){
                    const p=f.perception.actors.find(a=>a.id==='P-0').position
                    const centre=aim.clone().set(p[0],p[2]+1.12,-p[1]).project(camera)
                    const pix=out.getContext('2d').getImageData((centre.x+1)*out.width/2,(1-centre.y)*out.height/2,1,1).data
                    if(Math.max(...pix.slice(0,3))<45)throw Error('Missing pedestrian clothing colour')
                  }
                  return {people, dogs:dogs.count,leads:leads.count,
                          data:out.toDataURL('image/webp',.92).split(',')[1]}
                }""",
                    dict(mode=mode, view=view),
                )
                with Image.open(BytesIO(base64.b64decode(result.pop("data")))) as im:
                    frame = im.convert("RGB")
                return frame, result

            frames = []
            for i in range(24):
                seek(round(1.0 + i * 0.1, 1))
                im, info = capture("dog")
                frames.append(im)
            frames[0].save(
                ROOT / "docs/street-walk.webp",
                save_all=True,
                append_images=frames[1:],
                duration=100,
                loop=0,
                quality=89,
            )
            # Capture the upper steps after the crossing pedestrian clears the entrance.
            metrics["shopViewTime"] = round(footfall + 1.4, 1)
            seek(metrics["shopViewTime"])
            im, info = capture("shops")
            im.save(ROOT / "docs/shopfront.webp", quality=91)
            metrics["renderedAtShops"] = info
            origin, yaw = world.route.sample(world.stairs_at)

            def eye_point(along, side, above):
                x = origin[0] + along * math.cos(yaw) - side * math.sin(yaw)
                y = origin[1] + along * math.sin(yaw) + side * math.cos(yaw)
                return [x, world.ground(x, y) + above, -y]

            block, _ = capture("block", [eye_point(-32, -13, 3), eye_point(0, 7, 5)])
            block.save(ROOT / "docs/shopping-street.webp", quality=91)
            assert not errors, errors
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    (QA / "street-life.json").write_text(json.dumps(metrics, indent=2), encoding="utf8")
    print(json.dumps(metrics, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    check()
