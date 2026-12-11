import * as T from 'three'
import type { Area, XY } from '../types'
import { contains, instances, type Placement } from './geometry'
import { coloredModel, rod, type ModelPiece } from './modelGeometry'

export interface BuildingEnvelope {
  area: Area
  bottom: number
  top: number
  west: number
  east: number
  south: number
  north: number
}

export function envelope(
  area: Area,
  bottom: number,
  top: number,
): BuildingEnvelope {
  const xs = area.ring.map((p) => p[0]),
    ns = area.ring.map((p) => p[1])
  return {
    area,
    bottom,
    top,
    west: Math.min(...xs),
    east: Math.max(...xs),
    south: Math.min(...ns),
    north: Math.max(...ns),
  }
}

export function insideFootprint(b: BuildingEnvelope, x: number, n: number) {
  return (
    x >= b.west &&
    x <= b.east &&
    n >= b.south &&
    n <= b.north &&
    contains(b.area.ring, x, n) &&
    !b.area.holes.some((hole) => contains(hole, x, n))
  )
}

function equipment(kind: number) {
  const parts: ModelPiece[] = []
  const box = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: string,
    pitch = 0,
  ) => parts.push([new T.BoxGeometry(w, h, d).rotateX(pitch), color, [x, y, z]])
  if (kind === 0) {
    // A stair headhouse has a folded metal roof with a real ridge and eaves.
    box(0, 1.05, 0, 5.3, 2.1, 3.3, '#bbad98')
    box(1.33, 0.91, 1.67, 0.93, 1.82, 0.09, '#607478')
    box(-1.14, 1.27, 1.68, 1.23, 0.74, 0.1, '#56646a')
    for (const side of [-1, 1]) {
      const pitch = side * 0.31
      box(0, 2.39, side * 0.88, 5.65, 0.14, 1.93, '#4d6d76', pitch)
      for (let k = -3; k <= 3; k++)
        box(k * 0.77, 2.47, side * 0.88, 0.047, 0.045, 1.94, '#829897', pitch)
    }
    box(0, 2.72, 0, 5.7, 0.12, 0.15, '#97aaa5')
  } else if (kind === 1) {
    for (const x of [-1.57, 1.57]) {
      box(x, 0.51, 0, 2.62, 0.96, 1.66, '#bbbdb0')
      box(x, 0.1, 0, 2.72, 0.14, 1.8, '#667372')
      for (const offset of [-0.65, 0.65]) {
        parts.push([
          new T.CylinderGeometry(0.52, 0.54, 0.065, 14),
          '#465453',
          [x + offset, 1.018, 0],
        ])
        for (let k = -2; k <= 2; k++)
          box(
            x + offset,
            1.069,
            k * 0.145,
            0.89 - Math.abs(k) * 0.099,
            0.025,
            0.032,
            '#a1a99e',
          )
      }
      for (let k = 0; k < 4; k++)
        box(x, 0.3 + k * 0.142, 0.846, 2.21, 0.048, 0.028, '#6f7a73')
    }
  } else {
    const tilt = 0.25
    for (const x of [-1.58, 1.58]) {
      for (const z of [-0.91, 0.91]) {
        const h = 0.83 - z * Math.tan(tilt)
        box(x, h / 2, z, 0.11, h, 0.11, '#8e958d')
      }
    }
    for (const x of [-2.06, 0, 2.06]) {
      box(x, 0.83, 0, 2.01, 0.13, 2.42, '#486273', tilt)
      for (const dx of [-0.96, 0, 0.96])
        box(x + dx, 0.908, 0, 0.045, 0.03, 2.42, '#9da9a9', tilt)
      for (const z of [-1.15, -0.57, 0, 0.57, 1.15])
        box(
          x,
          0.909 - z * Math.sin(tilt),
          z * Math.cos(tilt),
          1.98,
          0.033,
          0.047,
          '#8b9b9f',
          tilt,
        )
    }
  }
  return coloredModel(parts)
}

// Clip proposed installations to real roof outlines, including concave returns,
// courtyards, and taller overlapping OSM building parts.
function fits(
  deck: BuildingEnvelope,
  others: BuildingEnvelope[],
  x: number,
  n: number,
  yaw: number,
) {
  const cs = Math.cos(yaw),
    sn = Math.sin(yaw)
  for (const u of [-4, 0, 4])
    for (const v of [-2.7, 0, 2.7]) {
      const east = x + cs * u - sn * v,
        north = n + sn * u + cs * v
      if (
        !insideFootprint(deck, east, north) ||
        others.some((b) => insideFootprint(b, east, north))
      )
        return false
    }
  const crosses = (p: XY, q: XY) => {
    const ax = (p[0] - x) * cs + (p[1] - n) * sn,
      ay = (p[1] - n) * cs - (p[0] - x) * sn
    const dx = (q[0] - p[0]) * cs + (q[1] - p[1]) * sn,
      dy = (q[1] - p[1]) * cs - (q[0] - p[0]) * sn
    let entry = 0,
      exit = 1
    for (const [start, delta, half] of [
      [ax, dx, 4],
      [ay, dy, 2.7],
    ]) {
      if (Math.abs(delta) < 0.00001) {
        if (Math.abs(start) > half) return false
      } else {
        const lo = (-half - start) / delta,
          hi = (half - start) / delta
        entry = Math.max(entry, Math.min(lo, hi))
        exit = Math.min(exit, Math.max(lo, hi))
      }
    }
    return entry <= exit
  }
  return ![deck, ...others].some((b) =>
    [b.area.ring, ...b.area.holes].some((ring) =>
      ring.some((p, i) => crosses(p, ring[(i + 1) % ring.length])),
    ),
  )
}

export function rooftopEquipment(
  group: T.Group,
  buildings: BuildingEnvelope[],
) {
  const batches: Placement[][] = [[], [], []]
  for (const [index, b] of buildings.entries()) {
    if (b.area.roof === '#1860af' || (b.area.height || 0) < 7 || b.area.base)
      continue
    const neighbours = buildings.filter(
      (o) =>
        o !== b &&
        o.top >= b.top - 0.3 &&
        o.west <= b.east &&
        o.east >= b.west &&
        o.north >= b.south &&
        o.south <= b.north,
    )
    let yaw = 0,
      longest = 0
    const ring = b.area.ring
    for (const [i, p] of ring.entries()) {
      const q = ring[(i + 1) % ring.length],
        len = Math.hypot(q[0] - p[0], q[1] - p[1])
      if (len > longest) {
        longest = len
        yaw = Math.atan2(q[1] - p[1], q[0] - p[0])
      }
    }
    const cols = Math.max(1, Math.ceil((b.east - b.west) / 32))
    const rows = Math.max(1, Math.ceil((b.north - b.south) / 30))
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const x = b.west + ((i + 0.42) * (b.east - b.west)) / cols
        const n = b.south + ((j + 0.48) * (b.north - b.south)) / rows
        // Leave the original paired condensers at the footprint centroid clear.
        const nearPlant =
          !b.area.part &&
          (b.area.height || 0) > 12 &&
          Math.abs(x - ring.reduce((s, p) => s + p[0], 0) / ring.length) < 7 &&
          Math.abs(n - ring.reduce((s, p) => s + p[1], 0) / ring.length) < 5
        if (nearPlant || !fits(b, neighbours, x, n, yaw)) continue
        batches[(index + 2 * i + j) % 3].push({
          p: [x, b.top + 0.025, -n],
          s: [1, 1, 1],
          yaw,
        })
      }
  }
  const mat = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.68,
    metalness: 0.17,
  })
  batches.forEach((batch, i) => {
    if (batch.length)
      instances(group, equipment(i), mat, batch).name = [
        'Roof headhouses',
        'Roof cooling plants',
        'Roof collectors',
      ][i]
  })
}

export function balconyRails(group: T.Group, balconies: Placement[]) {
  if (!balconies.length) return
  const parts: ModelPiece[] = [
    [new T.BoxGeometry(3.86, 0.13, 0.99), '#a7aa9e', [0, 0, 0.45]],
    [rod([-1.86, 0.94, 0.87], [1.86, 0.94, 0.87], 0.042), '#657777'],
    [new T.BoxGeometry(3.7, 0.34, 0.06), '#879793', [0, 0.36, 0.85]],
  ]
  for (const x of [-1.85, -0.92, 0, 0.92, 1.85])
    parts.push([rod([x, 0.09, 0.86], [x, 0.94, 0.86], 0.032), '#6f7771'])
  for (const x of [-1.85, 1.85])
    parts.push([rod([x, 0.94, 0], [x, 0.94, 0.87], 0.04), '#657777'])
  instances(
    group,
    coloredModel(parts),
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.76 }),
    balconies,
  ).name = 'Apartment balconies'
}
