import { SurfaceLighting } from './surfaceLighting'
import { balconyRails, envelope, rooftopEquipment, type BuildingEnvelope } from './roofscape'
import * as T from 'three'
import type { City, Layer, SolidRow, XY } from '../types'
import {
  contains,
  ground,
  instances,
  labelTexture,
  material,
  meshFrom,
  noise,
  type Placement,
} from './geometry'
import { plantTrees, treeGrates, type Planting } from './trees'
import { streetPlacement, streetscape } from './streetFurniture'
import { softBox } from './modelGeometry'
import { buildingTextures, facadeMaterial, roofMaterial, shopFinish, shopGlass } from './facades'
import { visibleWalls } from './sharedWalls'
import { streetFrontage } from './streetFrontage'

import {
  GroundSurface,
  groundOffsets,
  roadWidth,
  walking,
} from './groundSurface'

type Buffers = { p: number[]; i: number[]; uv: number[] }
const buffers = (): Buffers => ({ p: [], i: [], uv: [] })
const cube = new T.BoxGeometry(1, 1, 1)
const green: Record<string, string> = {
  park: '#778e65',
  grass: '#82986d',
  wood: '#687e59',
  garden: '#889779',
  forest: '#677d5a',
  water: '#6a898e',
  pitch: '#97a179',
  flowerbed: '#778b65',
  playground: '#b3a78e',
  pedestrian: '#b4b1a3',
}

function groundMesh(data: City, lighting: SurfaceLighting) {
  const g = data.dem,
    [x0, n0, x1, n1] = data.bounds
  const c = document.createElement('canvas')
  c.width = c.height = 1536
  const ctx = c.getContext('2d')!,
    rand = noise(813)
  ctx.fillStyle = '#a1a69b'
  ctx.fillRect(0, 0, c.width, c.height)
  const polygons = [...data.land].sort(
    (a, b) => Number(b.kind === 'park') - Number(a.kind === 'park'),
  )
  for (const a of polygons) {
    ctx.beginPath()
    for (const ring of [a.ring, ...a.holes])
      ring.forEach(([e, n], i) => {
        const x = ((e - x0) / (x1 - x0)) * c.width,
          y = ((n1 - n) / (n1 - n0)) * c.height
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
      })
    ctx.fillStyle = green[a.kind] || '#a4aa92'
    ctx.fill('evenodd')
  }
  for (let i = 0; i < 62000; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(68,73,53,.043)' : 'rgba(246,239,214,.065)'
    ctx.fillRect(
      rand() * c.width,
      rand() * c.height,
      1 + rand() * 3,
      1 + rand() * 2,
    )
  }
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = 4
  const b = buffers()
  for (let j = 0; j < g.rows; j++)
    for (let i = 0; i < g.cols; i++) {
      const e = g.x + i * g.step,
        n = g.y + j * g.step,
        k = j * g.cols + i
      b.p.push(e, g.values[k] + groundOffsets.land, -n)
      b.uv.push((e - x0) / (x1 - x0), (n - n0) / (n1 - n0))
      if (i + 1 < g.cols && j + 1 < g.rows)
        b.i.push(k, k + 1, k + g.cols, k + 1, k + g.cols + 1, k + g.cols)
    }
  const normalMap = tileMap('grass-normal'),
    roughnessMap = tileMap('grass-rough')
  normalMap.channel = roughnessMap.channel = 1
  const surface = new T.MeshStandardMaterial({
    map: tex,
    normalMap,
    normalScale: new T.Vector2(0.28, 0.28),
    roughnessMap,
    roughness: 1,
  })
  surface.onBeforeCompile = (s) => {
    s.vertexShader =
      'varying vec2 soilXY;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n soilXY=position.xz;',
      )
    s.fragmentShader =
      'varying vec2 soilXY;\n' +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
      float grit=fract(sin(dot(floor(soilXY*54.),vec2(12.9898,78.233)))*43758.5453);
      float grain=(1.-smoothstep(.01,.12,length(fwidth(soilXY))))*(grit-.5);
      diffuseColor.rgb*=.96+.22*grain+.044*sin(soilXY.x*1.7+sin(soilXY.y*.72));`,
      )
  }
  const grass = tileMap('grass-color', true)
  const gravel = tileMap('gravel-color', true),
    gravelNormal = tileMap('gravel-normal'),
    gravelRough = tileMap('gravel-rough')
  const original = surface.onBeforeCompile
  surface.onBeforeCompile = (shader, renderer) => {
    original.call(surface, shader, renderer)
    shader.uniforms.grassTile = { value: grass }
    shader.uniforms.gravelTile = { value: gravel }
    shader.uniforms.gravelNormal = { value: gravelNormal }
    shader.uniforms.gravelRough = { value: gravelRough }
    shader.fragmentShader =
      'uniform sampler2D grassTile, gravelTile, gravelNormal, gravelRough;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
       float turf=smoothstep(.006,.065,diffuseColor.g-diffuseColor.r);
       vec3 blades=texture2D(grassTile,soilXY/2.4).rgb;
       vec3 stone=texture2D(gravelTile,soilXY/2.3).rgb;
       diffuseColor.rgb=mix(diffuseColor.rgb*(.26+2.8*stone),diffuseColor.rgb*(.34+2.25*blades),turf);`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <normal_fragment_maps>',
        T.ShaderChunk.normal_fragment_maps.replaceAll(
          'texture2D( normalMap, vNormalMapUv ).xyz',
          'mix(texture2D(gravelNormal,soilXY/2.3).xyz,texture2D(normalMap,vNormalMapUv).xyz,turf)',
        ),
      )
      .replace(
        '#include <roughnessmap_fragment>',
        T.ShaderChunk.roughnessmap_fragment.replace(
          'texelRoughness.g',
          'mix(texture2D(gravelRough,soilXY/2.3).g,texelRoughness.g,turf)',
        ),
      )
  }
  lighting.apply(surface, true)
  surface.addEventListener('dispose', () => {
    for (const t of [grass,gravel,gravelNormal,gravelRough]) t.dispose()
    lighting.dispose()
  })
  const mesh = meshFrom(b.p, b.i, b.uv, surface)
  const uv1 = []
  for (let i = 0; i < b.p.length; i += 3)
    uv1.push(b.p[i] / 2.4, b.p[i + 2] / 2.4)
  mesh.geometry.setAttribute('uv1', new T.Float32BufferAttribute(uv1, 2))
  return mesh
}
const loader = new T.TextureLoader()
function tileMap(name: string, color = false) {
  const t = loader.load(
    '/assets/surfaces/' + name + (name.endsWith('-normal') ? '.jpg' : '.webp'),
  )
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.anisotropy = 8
  if (color) t.colorSpace = T.SRGBColorSpace
  return t
}
function pavement(kind: 'stone' | 'asphalt', lighting: SurfaceLighting) {
  const mat = new T.MeshStandardMaterial({
    map: tileMap(kind + '-color', true),
    normalMap: tileMap(kind + '-normal'),
    normalScale: new T.Vector2(0.64, 0.64),
    roughnessMap: tileMap(kind + '-rough'),
    roughness: 0.96,
    side: T.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  })
  if (kind === 'stone')
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
       float luminance = dot(diffuseColor.rgb, vec3(.2126,.7152,.0722));
       diffuseColor.rgb = mix(vec3(luminance)*vec3(.96,.98,1.),diffuseColor.rgb,.35);`,
      )
    }
  return lighting.apply(mat)
}
function register(
  rows: SolidRow[],
  kind: string,
  p: Placement,
  length: number,
  width: number,
  height: number,
  bottom: number,
) {
  rows.push([
    kind + '-' + rows.length,
    kind,
    p.p[0],
    -p.p[2],
    bottom,
    length,
    width,
    height,
    p.yaw || 0,
  ])
}
function roads(
  data: City,
  group: T.Group,
  surface: GroundSurface,
  solids: SolidRow[],
  nightfall: T.IUniform<number>,
  lighting: SurfaceLighting,
) {
  const paved = buffers(),
    asphalt = buffers(),
    stripes = buffers(),
    rand = noise(420),
    lights: Placement[] = [],
    cars: Placement[] = [],
    signals: Placement[] = [],
    benches: Placement[] = [],
    bins: Placement[] = []
  const lanes: { a: XY; dx: number; dy: number; len: number; width: number }[] =
    []
  function ribbon(
    b: Buffers,
    a: XY,
    d: XY,
    width: number,
    offset: number,
    raise: number,
  ) {
    const dx = d[0] - a[0],
      dy = d[1] - a[1],
      length = Math.hypot(dx, dy)
    if (length < 0.02) return
    const n = Math.max(1, Math.ceil(length / 2.8))
    const start = b.p.length / 3
    for (let j = 0; j <= n; j++)
      for (const side of [-1, 0, 1]) {
        const e =
            a[0] + (dx * j) / n - (dy / length) * ((side * width) / 2 + offset),
          y =
            a[1] + (dy * j) / n + (dx / length) * ((side * width) / 2 + offset)
        b.p.push(e, ground(data.dem, e, y) + raise, -y)
        b.uv.push(e / 3.6, y / 3.6)
      }
    for (let j = 0; j < n; j++)
      for (let s = 0; s < 2; s++) {
        const k = start + j * 3 + s
        b.i.push(k, k + 3, k + 1, k + 1, k + 3, k + 4)
      }
  }
  for (const road of data.roads) {
    const walk = walking.has(road.kind),
      width = roadWidth(road)
    for (let i = 1; i < road.p.length; i++) {
      const a = road.p[i - 1],
        d = road.p[i],
        dx = d[0] - a[0],
        dy = d[1] - a[1],
        len = Math.hypot(dx, dy)
      if (len < 0.02) continue
      ribbon(
        walk ? paved : asphalt,
        a,
        d,
        width,
        0,
        walk ? groundOffsets.walk : groundOffsets.road,
      )
      if (!walk && width >= 5) lanes.push({ a, dx, dy, len, width })
      if (walk || width < 7) continue
      ribbon(stripes, a, d, 0.13, width * 0.44, 0.038)
      for (let j = 1; j + 3 < len; j += 10) {
        const at = (s: number): XY => [
          a[0] + (dx * s) / len,
          a[1] + (dy * s) / len,
        ]
        ribbon(stripes, at(j), at(j + 3), 0.1, 0, 0.04)
      }
      for (let s = 15; s < len; s += 42) {
        const e = a[0] + (dx * s) / len - (dy / len) * (width / 2 + 0.8),
          n = a[1] + (dy * s) / len + (dx / len) * (width / 2 + 0.8),
          y = ground(data.dem, e, n)
        lights.push(
          streetPlacement([e, y, -n], Math.atan2(dy, dx) - Math.PI / 2),
        )
      }
      if (len > 16 && rand() < 0.35) {
        const u = rand(),
          e = a[0] + dx * u - (dy / len) * width * 0.22,
          n = a[1] + dy * u + (dx / len) * width * 0.22,
          high = ground(data.dem, e, n),
          yaw = Math.atan2(dy, dx)
        // Fit both axles and the track width to the road grade.
        const along = (s: number, t: number) =>
          ground(
            data.dem,
            e + (dx * s + dy * t) / len,
            n + (dy * s - dx * t) / len,
          )
        const tilt = Math.atan2(along(1.37, 0) - along(-1.35, 0), 2.72)
        const roll = -Math.atan2(along(0, 0.85) - along(0, -0.85), 1.7)
        cars.push({
          p: [e, high + groundOffsets.road + 0.003, -n],
          roll,
          tilt,
          s: [1, 1, 1],
          yaw,
          color: ['#8e999e', '#e0ded2', '#6b7a7a', '#ad7967'][
            Math.floor(rand() * 4)
          ],
        })
      }
    }
  }
  function atGround(x: number, n: number, yaw = 0) {
    return streetPlacement([x, surface.height(x, n), -n], yaw)
  }
  for (const f of data.fixtures) {
    const [x, n] = f.p
    if (f.kind === 'bench') {
      benches.push(atGround(x, n))
      continue
    }
    if (f.kind === 'street_lamp') {
      lights.push(atGround(x, n))
      continue
    }
    if (f.kind !== 'crossing' && f.kind !== 'traffic_signals') continue
    let nearest: (typeof lanes)[number] | undefined,
      closest = 12
    for (const lane of lanes) {
      const t = T.MathUtils.clamp(
        ((x - lane.a[0]) * lane.dx + (n - lane.a[1]) * lane.dy) /
          (lane.len * lane.len),
        0,
        1,
      )
      const dist = Math.hypot(
        x - lane.a[0] - t * lane.dx,
        n - lane.a[1] - t * lane.dy,
      )
      if (dist < closest) {
        nearest = lane
        closest = dist
      }
    }
    if (!nearest) continue
    const lx = nearest.dx / nearest.len,
      ln = nearest.dy / nearest.len
    if (f.kind === 'traffic_signals') {
      const offset =
        closest < nearest.width / 2 ? nearest.width / 2 + 0.38 - closest : 0
      signals.push(
        atGround(
          x - ln * offset,
          n + lx * offset,
          Math.atan2(ln, lx) - Math.PI / 2,
        ),
      )
    } else {
      for (
        let side = -nearest.width / 2 + 0.5;
        side < nearest.width / 2 - 0.25;
        side += 0.85
      ) {
        const e = x - ln * side,
          north = n + lx * side
        ribbon(
          stripes,
          [e - lx * 1.5, north - ln * 1.5],
          [e + lx * 1.5, north + ln * 1.5],
          0.42,
          0,
          0.048,
        )
      }
    }
  }
  // Additional seating beside the park entrance is an illustrative streetscape detail.
  benches.push(atGround(-81.2, 535.2, -0.34), atGround(-78.6, 536.1, -0.34))
  bins.push(atGround(-79.8, 536.2))
  const seatFootings: Placement[] = []
  for (const bench of benches) {
    const [e, , z] = bench.p,
      yaw = bench.yaw || 0,
      north = -z
    const feet = [-0.71, 0.71].map(
      (x) => [e + Math.cos(yaw) * x, north + Math.sin(yaw) * x] as XY,
    )
    const heights = feet.map(([x, n]) =>
      [-0.31, 0.31].map((side) =>
        surface.height(x + Math.sin(yaw) * side, n - Math.cos(yaw) * side),
      ),
    )
    const level = Math.max(...heights.flat()) + 0.025
    bench.p[1] = level
    feet.forEach(([x, n], i) => {
      const bottom = Math.min(...heights[i]) - 0.055
      seatFootings.push({
        p: [x, (bottom + level) / 2, -n],
        s: [0.165, level - bottom, 0.65],
        yaw,
      })
    })
  }
  instances(group, cube, material('#838779'), seatFootings)
  for (const p of cars)
    register(solids, 'vehicle', p, 4.68, 1.94, 1.67, p.p[1] - 0.11)
  for (const p of lights)
    register(solids, 'column', p, 0.34, 0.34, 5.54, p.p[1])
  for (const p of signals)
    register(solids, 'column', p, 0.36, 0.36, 4.2, p.p[1])
  for (const p of benches)
    register(solids, 'bench', p, 1.94, 0.74, 0.96, p.p[1] - 0.04)
  for (const p of bins) register(solids, 'bin', p, 0.55, 0.55, 1.02, p.p[1])
  lighting.lamps(lights)
  streetscape(group, cars, lights, signals, benches, bins, nightfall)
  group.add(
    meshFrom(paved.p, paved.i, paved.uv, pavement('stone', lighting)),
    meshFrom(asphalt.p, asphalt.i, asphalt.uv, pavement('asphalt', lighting)),
    meshFrom(
      stripes.p,
      stripes.i,
      stripes.uv,
      new T.MeshBasicMaterial({ color: 0xd6d1bd, side: T.DoubleSide }),
    ),
  )
  // A continuous, metre-mapped pavement ribbon with shared edge vertices at turns.
  const walk = buffers(),
    borders = buffers(),
    drains: Placement[] = [],
    slots: Placement[] = []
  const route = data.circuit.sidewalk ?? data.circuit.path,
    width = data.circuit.width
  let station = 0,
    nextDrain = 18
  const ribbonPoints: XY[] = []
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1],
      b = route[i],
      len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const count = Math.max(1, Math.ceil(len / 1.4))
    for (let j = 0; j < count; j++)
      ribbonPoints.push([
        a[0] + ((b[0] - a[0]) * j) / count,
        a[1] + ((b[1] - a[1]) * j) / count,
      ])
  }
  const n = ribbonPoints.length
  const crossSection = [-1, -.75, -.5, -.25, 0, .25, .5, .75, 1]
  for (let i = 0; i <= n; i++) {
    const at = ribbonPoints[i % n],
      prev = ribbonPoints[(i + n - 1) % n],
      next = ribbonPoints[(i + 1) % n]
    const yaw = Math.atan2(next[1] - prev[1], next[0] - prev[0]),
      sn = Math.sin(yaw),
      cs = Math.cos(yaw)
    if (i) station += Math.hypot(at[0] - prev[0], at[1] - prev[1])
    const plaza = data.circuit.forecourt
    const apron = plaza ? (plaza.paving ?? plaza.setback) * T.MathUtils.smoothstep(
      Math.min(station-plaza.start, plaza.end-station), 0, plaza.taper) : 0
    let rightPocket = 0, leftPocket = apron
    for (const bay of data.circuit.serviceBays ?? []) {
      const depth = bay.depth * T.MathUtils.smoothstep(14 - Math.abs(station - bay.station), 0, 6)
      if (bay.side > 0) leftPocket = Math.max(leftPocket, depth)
      else rightPocket = Math.max(rightPocket, depth)
    }
    const edgeOffset = (side: number) => side > 0 ? leftPocket : side < 0 ? -rightPocket : 0
    for (const side of crossSection) {
      const lateral = width * 0.5 * side + Math.abs(side) * edgeOffset(side)
      const x = at[0] - sn * lateral,
        y = at[1] + cs * lateral
      walk.p.push(x, ground(data.dem, x, y) + 0.057, -y)
      walk.uv.push(station / 2.25, lateral / 2.25)
    }
    if (i) {
      const stride = crossSection.length
      for (let c = 0; c < stride - 1; c++) {
        const j = (i - 1) * stride + c
        walk.i.push(j, j + stride, j + 1, j + 1, j + stride, j + stride + 1)
      }
    }
    // Flush granite edging has a bevel and an exposed side down to the verge.
    for (const side of [-1, 1]) {
      const edge = [
        [0, 0.057],
        [0.104, 0.057],
        [0.115, 0.051],
        [0.115, 0.005],
      ]
      for (const [d, h] of edge) {
        const lateral = side * (width * 0.5 + d) + edgeOffset(side),
          x = at[0] - sn * lateral,
          y = at[1] + cs * lateral
        borders.p.push(x, ground(data.dem, x, y) + h, -y)
        borders.uv.push(station + (side > 0 ? 0.25 : 0), d)
      }
      if (i) {
        const previous = (i - 1) * 8 + (side > 0 ? 4 : 0)
        for (let k = previous; k < previous + 3; k++)
          if (side > 0) borders.i.push(k, k + 8, k + 1, k + 1, k + 8, k + 9)
          else borders.i.push(k, k + 1, k + 8, k + 1, k + 9, k + 8)
      }
    }
    if (station > nextDrain) {
      const x = at[0] - sn * (width * 0.5 - 0.25),
        y = at[1] + cs * (width * 0.5 - 0.25)
      const z = ground(data.dem, x, y) + 0.059
      drains.push({ p: [x, z, -y], s: [0.59, 0.015, 0.23], yaw })
      for (let k = -4; k <= 4; k++)
        slots.push({
          p: [x + k * 0.056 * cs, z + 0.009, -y - k * 0.056 * sn],
          s: [0.017, 0.004, 0.17],
          yaw,
        })
      nextDrain += 26
    }
  }
  group.add(meshFrom(walk.p, walk.i, walk.uv, pavement('stone', lighting)))
  const granite = new T.MeshStandardMaterial({
    color: '#999992',
    roughness: 0.91,
    side: T.DoubleSide,
  })
  granite.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'varying vec2 kerbUV;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n kerbUV=uv;',
      )
    shader.fragmentShader =
      'varying vec2 kerbUV;\n' +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
       float tile=kerbUV.x/.72;
       float seam=abs(fract(tile+.5)-.5)*.72;
       float joint=smoothstep(.002,.004+fwidth(kerbUV.x),seam);
       float fleck=fract(sin(dot(floor(kerbUV*240.),vec2(12.9898,78.233)))*43758.5453);
       float stone=fract(sin(floor(tile+.5)*54.23)*756.36);
       diffuseColor.rgb *= mix(.59, .89+.13*stone+(fleck-.5)*.12*(1.-smoothstep(.001,.012,fwidth(kerbUV.x))),joint);`,
      )
  }
  group.add(meshFrom(borders.p, borders.i, borders.uv, granite))
  instances(group, cube, material('#626561', 0.68), drains)
  instances(group, cube, material('#282b2a'), slots)
}
function buildings(data: City, group: T.Group, solids: SolidRow[], nightfall: T.IUniform<number>) {
  const finishes = buildingTextures(nightfall)
  const envelopes: BuildingEnvelope[] = [], balconies: Placement[] = []
  const rand = noise(177),
    walls: Placement[] = [],
    rims: Placement[] = [],
    details: Placement[] = [],
    facadeInfo: number[] = [],
    floorOffsets: number[] = [],
    roof = buffers(), soffits = buffers(),
    roofColors: number[] = []
  for (const b of data.buildings) {
    if (b.outline) continue
    const frontage = data.circuit.frontage?.building === b.id ? data.circuit.frontage : undefined
    const rings = [b.ring, ...b.holes],
      h = b.height || 15
    const mean = b.ring.reduce(
      (p, v) => [p[0] + v[0] / b.ring.length, p[1] + v[1] / b.ring.length],
      [0, 0],
    )
    // OSM min_height is clearance above local ground. A raised building can span
    // several DEM cells on a hill, so a centroid alone can close its underpass.
    let base = ground(data.dem, mean[0], mean[1])
    if ((b.base ?? 0) > 0) {
      for (let i = 0; i < b.ring.length; i++) {
        const a = b.ring[i],
          end = b.ring[(i + 1) % b.ring.length]
        const intervals = Math.max(
          1,
          Math.ceil(Math.hypot(end[0] - a[0], end[1] - a[1]) / 5),
        )
        for (let j = 0; j <= intervals; j++) {
          const t = j / intervals
          base = Math.max(
            base,
            ground(
              data.dem,
              a[0] + t * (end[0] - a[0]),
              a[1] + t * (end[1] - a[1]),
            ),
          )
        }
      }
    }
    const top = base + h
    envelopes.push(envelope(b, b.base ? base+b.base : -Infinity, top))
    const civic = b.roof === '#1860af',
      color =
        b.color ||
        ['#c3c7bd', '#aab7b6', '#d6d1bf', '#a4adb0', '#cfcabd'][
          Math.floor(rand() * 5)
        ]
    const seed = rand() * 41
    const coloredTower = b.color === '#f1d748' || b.color === '#e72e21'
    const family = civic
      ? 4
      : coloredTower
        ? 3
        : b.kind === 'apartments'
          ? 2
          : h >= 46 || b.kind === 'commercial' || b.kind === 'service'
            ? 1
            : 0
    let entrance:
      | { x: number; n: number; yaw: number; len: number; base: number }
      | undefined
    const p2 = rings.map((r) => r.map((p) => new T.Vector2(...p)))
    const outward = T.ShapeUtils.isClockWise(p2[0]) ? -1 : 1
    const tri = T.ShapeUtils.triangulateShape(p2[0], p2.slice(1))
    if (b.base) {
      const start = soffits.p.length / 3
      for (const ring of rings) for (const [x,n] of ring) {
        soffits.p.push(x,base+b.base,-n)
        soffits.uv.push(x/6,n/6)
      }
      for (const [a,b,c] of tri) soffits.i.push(start+c,start+b,start+a)
    }
    const offset = roof.p.length / 3
    const crown = (x: number) =>
      civic ? 1.6 * Math.cos((x - mean[0]) / 45) : 0
    const roofColor = new T.Color(b.roof || '#a4a99e')
    for (const ring of rings)
      for (const [x, n] of ring) {
        roof.p.push(x, top + crown(x), -n)
        roof.uv.push(x / 8, n / 8)
        roofColors.push(roofColor.r, roofColor.g, roofColor.b)
      }
    const roofTri = (a: number, b: number, c: number, depth: number) => {
      const pos = (i: number): XY => [roof.p[i * 3], -roof.p[i * 3 + 2]]
      const pa = pos(a),
        pb = pos(b),
        pc = pos(c)
      if (
        !civic ||
        depth === 0 ||
        Math.max(
          Math.hypot(pa[0] - pb[0], pa[1] - pb[1]),
          Math.hypot(pa[0] - pc[0], pa[1] - pc[1]),
          Math.hypot(pb[0] - pc[0], pb[1] - pc[1]),
        ) < 16
      ) {
        roof.i.push(a, b, c)
        return
      }
      const mid = (u: XY, v: XY) => {
        const x = (u[0] + v[0]) / 2,
          n = (u[1] + v[1]) / 2,
          i = roof.p.length / 3
        roof.p.push(x, top + crown(x), -n)
        roof.uv.push(x / 8, n / 8)
        roofColors.push(roofColor.r, roofColor.g, roofColor.b)
        return i
      }
      const ab = mid(pa, pb),
        bc = mid(pb, pc),
        ca = mid(pc, pa)
      roofTri(a, ab, ca, depth - 1)
      roofTri(ab, b, bc, depth - 1)
      roofTri(ca, bc, c, depth - 1)
      roofTri(ab, bc, ca, depth - 1)
    }
    for (const t of tri) {
      if (civic) roofTri(offset + t[0], offset + t[1], offset + t[2], 4)
      else roof.i.push(offset + t[0], offset + t[1], offset + t[2])
    }
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i],
          c = ring[(i + 1) % ring.length],
          dx = c[0] - a[0],
          dn = c[1] - a[1],
          len = Math.hypot(dx, dn)
        if (len < 0.05) continue
        const shopWall = frontage && ring === b.ring && i === frontage.edge
        const x = (a[0] + c[0]) / 2,
          n = (a[1] + c[1]) / 2,
          yaw = Math.atan2(dn, dx),
          bottom = shopWall ? frontage.lintel : b.base
            ? base + b.base
            : Math.min(ground(data.dem, x, n) - 1, base),
          upper = top + crown(x)
        walls.push({
          p: [x, (upper + bottom) / 2, -n],
          s: [len, upper - bottom, 0.28],
          yaw,
          color: civic ? '#32618a' : color,
        })
        const cladding = b.kind === 'service' && b.base ? 5 : frontage ? 0 : family
        facadeInfo.push(cladding, seed)
        floorOffsets.push(bottom - base)
        if (
          !shopWall && !b.base &&
          !civic &&
          ring === b.ring &&
          len > 9 &&
          (!entrance || len > entrance.len)
        )
          entrance = { x, n, yaw, len, base: ground(data.dem, x, n) }
        if (len > 5 && upper - bottom > 5 && !civic) {
          const color =
            family === 3 ? b.color! : family === 1 ? '#6e8184' : '#bbb8aa'
          details.push({
            p: [x, upper - 0.74, -n],
            s: [len, 0.15, 0.45],
            yaw,
            color,
          })
          if (!b.base && !shopWall)
            details.push({
              p: [x, base + 3.68, -n],
              s: [len, 0.22, 0.5],
              yaw,
              color,
            })
          if (family === 2 && len >= 12) {
            const floors = Math.floor(h / 3.04)
            for (let floor = 2; floor < floors; floor += 3) {
              for (let k = 0; k < Math.floor(len / 10); k++) {
                const d = ((k + 0.5) * len) / Math.floor(len / 10) - len / 2
                if (ring === b.ring) balconies.push({
                  p: [x+Math.cos(yaw)*d+outward*.16*Math.sin(yaw),
                      base+floor*3.04, -n-Math.sin(yaw)*d+outward*.16*Math.cos(yaw)],
                  s: [1,1,1], yaw: yaw + (outward < 0 ? Math.PI : 0),
                })
                details.push({
                  p: [
                    x + Math.cos(yaw) * d,
                    base + floor * 3.04,
                    -n - Math.sin(yaw) * d,
                  ],
                  s: [3.9, 0.19, 1.05],
                  yaw,
                  color: '#b6b3a6',
                })
              }
            }
          }
        }
        rims.push({
          p: [x, upper, -n],
          s: [len + 0.12, civic ? 2.8 : 0.38, civic ? 3.2 : 0.62],
          yaw,
          color: civic ? '#597fa9' : '#d4d3c8',
        })
      }
    if (frontage) group.add(streetFrontage(frontage, b, solids, shopGlass(finishes), shopFinish(finishes), top, nightfall))
    if (entrance && !b.part && family !== 3) {
      const e = entrance
      details.push({
        p: [e.x, e.base + 3.19, -e.n],
        s: [Math.min(8, e.len * 0.45), 0.23, 2.0],
        yaw: e.yaw,
        color: '#7a8886',
      })
      for (const side of [-1, 1]) {
        const d = side * Math.min(3.2, e.len * 0.17)
        details.push({
          p: [
            e.x + Math.cos(e.yaw) * d,
            e.base + 1.49,
            -e.n - Math.sin(e.yaw) * d,
          ],
          s: [0.17, 3.0, 0.52],
          yaw: e.yaw,
          color: '#657572',
        })
      }
    }
    if (
      !b.part &&
      !civic &&
      h > 12 &&
      [-4, 4].every((dx) =>
        [-3, 3].every(
          (dn) =>
            contains(b.ring, mean[0] + dx, mean[1] + dn) &&
            !b.holes.some((hole) => contains(hole, mean[0] + dx, mean[1] + dn)),
        ),
      )
    ) {
      for (const k of [-1, 1]) {
        const x = mean[0] + k * 1.8,
          n = mean[1]
        details.push(
          { p: [x, top + 0.54, -n], s: [2.25, 1.05, 2.2], color: '#929c97' },
          { p: [x, top + 1.1, -n], s: [2.41, 0.12, 2.33], color: '#c1c3b6' },
        )
        for (let l = 0; l < 4; l++)
          details.push({
            p: [x, top + 0.34 + l * 0.14, -n + 1.12],
            s: [1.72, 0.052, 0.038],
            color: '#626f6d',
          })
      }
    }
  }
  for (const p of [...walls, ...rims, ...details])
    register(
      solids,
      'structure',
      p,
      p.s[0],
      p.s[2],
      p.s[1],
      p.p[1] - p.s[1] / 2,
    )
  const faces = visibleWalls(walls)
  faces.sources.forEach((source, i) => { faces.offsets[2*i+1] += floorOffsets[source] })
  const bays = cube.clone()
  bays.setAttribute(
    'facadeInfo',
    new T.InstancedBufferAttribute(
      new Float32Array(
        faces.sources.flatMap((i) => [
          facadeInfo[2 * i],
          facadeInfo[2 * i + 1],
        ]),
      ),
      2,
    ),
  )
  bays.setAttribute(
    'facadeOrigin',
    new T.InstancedBufferAttribute(new Float32Array(faces.offsets), 2),
  )
  const facades = instances(group, bays, facadeMaterial(finishes), faces.pieces)
  facades.name = 'Building facades'
  facades.userData.sharedArea = faces.hiddenArea
  instances(
    group,
    cube,
    material('white', 0.69),
    visibleWalls(details).pieces,
    false,
  )
  instances(group, cube, material('white'), visibleWalls(rims).pieces)
  const roofs = meshFrom(roof.p, roof.i, roof.uv, roofMaterial(finishes))
  roofs.geometry.setAttribute(
    'color',
    new T.Float32BufferAttribute(roofColors, 3),
  )
  group.add(roofs)
  if (soffits.i.length) {
    const underside = meshFrom(soffits.p, soffits.i, soffits.uv, new T.MeshStandardMaterial({
      color: '#9d9b8e', roughness: .89, side: T.DoubleSide,
    }))
    underside.name = 'Covered passages'
    group.add(underside)
  }
  rooftopEquipment(group, envelopes)
  balconyRails(group, balconies)
  return envelopes
}
function vegetation(
  data: City,
  group: T.Group,
  surface: GroundSurface,
  solids: SolidRow[],
) {
  const rand = noise(9051),
    trees: Planting[] = [],
    plinths: Placement[] = []
  const buildingBounds = data.buildings
    .filter((b) => !b.outline && !b.base)
    .map((b) => ({
      area: b,
      x0: Math.min(...b.ring.map((p) => p[0])),
      x1: Math.max(...b.ring.map((p) => p[0])),
      n0: Math.min(...b.ring.map((p) => p[1])),
      n1: Math.max(...b.ring.map((p) => p[1])),
    }))
  const pathCells = new Map<string, [XY, XY, number][]>()
  for (const r of data.roads)
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1],
        b = r.p[i],
        margin = Math.max(2, r.width / 2) + 0.8
      for (
        let x = Math.floor((Math.min(a[0], b[0]) - margin) / 16);
        x <= Math.floor((Math.max(a[0], b[0]) + margin) / 16);
        x++
      )
        for (
          let y = Math.floor((Math.min(a[1], b[1]) - margin) / 16);
          y <= Math.floor((Math.max(a[1], b[1]) + margin) / 16);
          y++
        ) {
          const k = x + ',' + y,
            items = pathCells.get(k) || []
          items.push([a, b, margin])
          pathCells.set(k, items)
        }
    }
  const occupied = (x: number, n: number) =>
    (pathCells.get(Math.floor(x / 16) + ',' + Math.floor(n / 16)) || []).some(
      ([a, b, w]) => {
        const dx = b[0] - a[0],
          dy = b[1] - a[1],
          u = T.MathUtils.clamp(
            ((x - a[0]) * dx + (n - a[1]) * dy) / (dx * dx + dy * dy || 1),
            0,
            1,
          )
        return Math.hypot(x - a[0] - u * dx, n - a[1] - u * dy) < w
      },
    )
  function tree(e: number, n: number, small = false) {
    if (
      occupied(e, n) ||
      buildingBounds.some(
        (b) =>
          e >= b.x0 &&
          e <= b.x1 &&
          n >= b.n0 &&
          n <= b.n1 &&
          contains(b.area.ring, e, n) &&
          !b.area.holes.some((h) => contains(h, e, n)),
      )
    )
      return
    const y = surface.height(e, n) - 0.028,
      h = (small ? 3.9 : 5.3) + rand() * 2.5
    const palm = small && Math.cos(e * 0.035 + n * 0.019) > 0.48
    const width = h * (0.85 + 0.22 * rand())
    trees.push({
      p: [e, y, -n],
      s: [width, palm ? h * 1.28 : h, width],
      yaw: rand() * Math.PI * 2,
      palm, roadside: small,
    })
  }
  const places = data.land.filter((a) =>
    ['park', 'garden', 'grass', 'wood', 'forest', 'flowerbed'].includes(a.kind),
  )
  for (const area of places) {
    const xs = area.ring.map((p) => p[0]),
      ns = area.ring.map((p) => p[1])
    const spacing = area.kind === 'park' ? 20 : 14
    for (let x = Math.min(...xs); x < Math.max(...xs); x += spacing)
      for (let n = Math.min(...ns); n < Math.max(...ns); n += spacing) {
        const e = x + rand() * spacing,
          nn = n + rand() * spacing
        if (
          contains(area.ring, e, nn) &&
          !area.holes.some((h) => contains(h, e, nn))
        )
          tree(e, nn)
      }
  }
  for (const r of data.roads.filter(
    (r) => !walking.has(r.kind) && r.width > 7,
  )) {
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1],
        b = r.p[i],
        dx = b[0] - a[0],
        dn = b[1] - a[1],
        len = Math.hypot(dx, dn)
      for (let d = 8; d < len; d += 16)
        for (const side of [-1, 1]) {
          const offset = (r.width / 2 + 1.8) * side
          tree(
            a[0] + (dx * d) / len - (dn * offset) / len,
            a[1] + (dn * d) / len + (dx * offset) / len,
            true,
          )
        }
    }
  }
  for (const f of data.fixtures) if (f.kind === 'tree') tree(...f.p)
  for (const p of trees)
    register(
      solids,
      'tree',
      p,
      p.s[0] * 0.13,
      p.s[2] * 0.13,
      p.s[1] * 0.68,
      p.p[1],
    )
  treeGrates(group, trees, surface)
  plantTrees(group, trees)
  // Park wayfinding is an illustrative streetscape feature beside the south-gate walk.
  const x = -82,
    n = 539,
    y = ground(data.dem, x, n)
  const blocks: Placement[] = []
  for (const e of [x, x + 2.1]) {
    const foot = surface.height(e, n),
      top = y + 2.04
    blocks.push({ p: [e, foot - 0.025, -n], s: [0.34, 0.27, 0.37] })
    plinths.push({
      p: [e, (top + foot + 0.085) / 2, -n],
      s: [0.13, top - foot - 0.085, 0.13],
    })
  }
  instances(group, cube, material('#84887d'), blocks)
  instances(group, cube, material('#514f47'), plinths)
  for (const p of [...blocks, ...plinths])
    register(solids, 'column', p, p.s[0], p.s[2], p.s[1], p.p[1] - p.s[1] / 2)
  register(
    solids,
    'sign',
    { p: [x + 1.05, y + 1.92, -n], s: [1, 1, 1] },
    2.62,
    0.2,
    0.76,
    y + 1.57,
  )
  const face = labelTexture('步行入口')
  face.anisotropy = 8
  const sign = new T.Mesh(
    new T.BoxGeometry(2.45, 0.63, 0.1),
    new T.MeshStandardMaterial({
      map: face,
      roughness: 0.8,
    }),
  )
  sign.position.set(x + 1.05, y + 1.92, -n)
  const frame = new T.Mesh(
    softBox(2.51, 0.69, 0.13, 0.028),
    material('#60665a', 0.53),
  )
  frame.position.copy(sign.position)
  sign.scale.z = 1.45
  const coping = new T.Mesh(
    softBox(2.62, 0.075, 0.2, 0.018),
    material('#8d8876', 0.67),
  )
  coping.position.set(x + 1.05, y + 2.277, -n)
  group.add(sign, frame, coping)
  return trees
}
export function buildCity(
  data: City,
  groups: Record<Layer, T.Group>,
  surface: GroundSurface,
  nightfall: T.IUniform<number>,
) {
  const lighting = new SurfaceLighting(data, nightfall)
  groups.ground.add(groundMesh(data, lighting))
  const solids: SolidRow[] = []
  roads(data, groups.roads, surface, solids, nightfall, lighting)
  const envelopes = buildings(data, groups.buildings, solids, nightfall)
  const plantings = vegetation(data, groups.ground, surface, solids)
  lighting.trees(plantings)
  return { solids, envelopes, plantings }
}
