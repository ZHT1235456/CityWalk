import * as T from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { Vec } from '../types'

export const softBox = (x: number, y: number, z: number, bevel: number) =>
  new RoundedBoxGeometry(x, y, z, 1, bevel)

export function ellipsoid(x: number, y: number, z: number, segments = 14) {
  return new T.SphereGeometry(1, segments, Math.ceil(segments / 1.6)).scale(
    x,
    y,
    z,
  )
}

export function rod(a: Vec, b: Vec, base: number, tip = base, sides = 10) {
  const start = new T.Vector3(...a),
    end = new T.Vector3(...b)
  const axis = end.clone().sub(start)
  const geo = new T.CylinderGeometry(tip, base, axis.length(), sides)
  geo.applyQuaternion(
    new T.Quaternion().setFromUnitVectors(
      new T.Vector3(0, 1, 0),
      axis.normalize(),
    ),
  )
  const m = start.lerp(end, 0.5)
  return geo.translate(m.x, m.y, m.z)
}

// An elliptical loft with independent forward offsets at each height.
export function profile(rings: [number, number, number, number][], sides = 16) {
  const points: number[] = [],
    indices: number[] = []
  for (let i = 0; i < rings.length; i++) {
    const [h, rx, rz, cx] = rings[i]
    for (let j = 0; j < sides; j++) {
      const a = (j * Math.PI * 2) / sides
      points.push(cx + rx * Math.cos(a), h, rz * Math.sin(a))
      if (i) {
        const p = (i - 1) * sides + j,
          q = (i - 1) * sides + ((j + 1) % sides)
        indices.push(p, p + sides, q, q, p + sides, q + sides)
      }
    }
  }
  for (let j = 1; j < sides - 1; j++) {
    const top = (rings.length - 1) * sides
    indices.push(0, j, j + 1, top, top + j + 1, top + j)
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

export type ModelPiece = [
  geometry: T.BufferGeometry,
  color: string,
  offset?: Vec,
]
export function coloredModel(pieces: ModelPiece[], indexed = false) {
  const surfaces = pieces.map(([geo, color, offset]) => {
    const surface = !indexed && geo.index ? geo.toNonIndexed() : geo
    if (surface !== geo) geo.dispose()
    for (const name of Object.keys(surface.attributes))
      if (name !== 'position' && name !== 'normal')
        surface.deleteAttribute(name)
    if (offset) surface.translate(...offset)
    const count = surface.getAttribute('position').count
    if (indexed && !surface.index) {
      surface.setIndex(Array.from({ length: count }, (_, i) => i))
    }
    const colors = new Float32Array(count * 3),
      tint = new T.Color(color)
    for (let i = 0; i < count; i++) tint.toArray(colors, i * 3)
    surface.setAttribute('color', new T.BufferAttribute(colors, 3))
    return surface
  })
  const merged = mergeGeometries(surfaces)!
  for (const s of surfaces) s.dispose()
  return merged
}
