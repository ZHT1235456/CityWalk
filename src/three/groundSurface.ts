import type { City, XY } from '../types'
import { ground } from './geometry'

export const walking = new Set([
  'path',
  'footway',
  'pedestrian',
  'steps',
  'cycleway',
  'living_street',
  'crossing',
])
export const groundOffsets = { land: -0.075, walk: 0.022, road: 0.005 }
export const roadWidth = (r: City['roads'][number]) =>
  walking.has(r.kind) ? Math.max(r.width, 3.15) : r.width
type Strip = {
  a: XY
  dx: number
  dn: number
  squaredLength: number
  halfWidth: number
  offset: number
}

// The rendered terrain and draped road surfaces have small independent Z offsets.
export class GroundSurface {
  private cells = new Map<string, Strip[]>()
  constructor(private city: City) {
    for (const road of city.roads) {
      const halfWidth = roadWidth(road) / 2
      const offset = walking.has(road.kind)
        ? groundOffsets.walk
        : groundOffsets.road
      for (let i = 1; i < road.p.length; i++) {
        const a = road.p[i - 1],
          b = road.p[i],
          dx = b[0] - a[0],
          dn = b[1] - a[1],
          squaredLength = dx * dx + dn * dn
        if (squaredLength < 0.0004) continue
        const strip = { a, dx, dn, squaredLength, halfWidth, offset }
        const left = Math.floor((Math.min(a[0], b[0]) - halfWidth) / 16),
          right = Math.floor((Math.max(a[0], b[0]) + halfWidth) / 16)
        const bottom = Math.floor((Math.min(a[1], b[1]) - halfWidth) / 16),
          top = Math.floor((Math.max(a[1], b[1]) + halfWidth) / 16)
        for (let x = left; x <= right; x++)
          for (let n = bottom; n <= top; n++) {
            const key = x + ',' + n,
              cell = this.cells.get(key)
            if (cell) cell.push(strip)
            else this.cells.set(key, [strip])
          }
      }
    }
  }
  height(e: number, n: number) {
    let offset = groundOffsets.land
    const cell = this.cells.get(Math.floor(e / 16) + ',' + Math.floor(n / 16))
    if (cell)
      for (const s of cell) {
        const x = e - s.a[0],
          y = n - s.a[1],
          t = (x * s.dx + y * s.dn) / s.squaredLength
        if (t < 0 || t > 1) continue
        const de = x - t * s.dx,
          dn = y - t * s.dn
        if (de * de + dn * dn < s.halfWidth * s.halfWidth)
          offset = Math.max(offset, s.offset)
      }
    return ground(this.city.dem, e, n) + offset
  }
}
