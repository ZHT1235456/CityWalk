import * as T from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { coloredModel, rod, type ModelPiece } from './modelGeometry'
import { noise } from './geometry'
import type { Vec } from '../types'

export function distantCrown(simple: boolean) {
  const rand = noise(4198),
    lobes: T.BufferGeometry[] = []
  const count = simple ? 7 : 10
  for (let l = 0; l < count; l++) {
    const a = l * 2.399,
      central = l >= count - (simple ? 2 : 3),
      r = central ? 0.062 : 0.22
    const geo = new T.IcosahedronGeometry(1, simple ? 0 : 1)
    const pos = geo.getAttribute('position'),
      cols = new Float32Array(pos.count * 3)
    const dx = Math.cos(a) * r,
      dz = Math.sin(a) * r,
      dy = central ? 0.79 : 0.65 + rand() * 0.075
    const tint = new T.Color().setHSL(
      0.242 + rand() * 0.026,
      0.22 + rand() * 0.085,
      0.33 + rand() * 0.061,
      T.SRGBColorSpace,
    )
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i),
        y = pos.getY(i),
        z = pos.getZ(i)
      const variation =
        Math.sin(x * 8.1 + z * 6.8 + a) * Math.cos(y * 8 - z * 4.7) * 0.13 +
        0.05 * Math.sin(z * 17 + a)
      const scale = 1 + variation
      pos.setXYZ(
        i,
        x * 0.205 * scale + dx,
        y * (central ? 0.22 : 0.2) * scale + dy,
        z * 0.204 * scale + dz,
      )
      const light = 0.81 + 0.22 * y + 0.2 * variation,
        idx = i * 3
      cols[idx] = tint.r * light
      cols[idx + 1] = tint.g * light
      cols[idx + 2] = tint.b * light
    }
    geo.computeVertexNormals()
    geo.setAttribute('color', new T.BufferAttribute(cols, 3))
    geo.deleteAttribute('uv')
    lobes.push(geo)
  }
  lobes.push(
    coloredModel([
      [
        new T.CylinderGeometry(0.015, 0.026, 0.64, 6).translate(0, 0.32, 0),
        '#766956',
      ],
    ]),
  )
  const canopy = mergeGeometries(lobes)!
  for (const g of lobes) g.dispose()
  return canopy
}

// Folded blades catch skylight differently on the two sides of a leaf.
function blades(
  leaves: { base: Vec; middle: Vec; tip: Vec; width: number; color: string }[],
) {
  const p: number[] = [],
    colors: number[] = [],
    idx: number[] = []
  for (const leaf of leaves) {
    const a = new T.Vector3(...leaf.base),
      m = new T.Vector3(...leaf.middle),
      b = new T.Vector3(...leaf.tip)
    const across = new T.Vector3(b.z - a.z, 0, a.x - b.x)
      .normalize()
      .multiplyScalar(leaf.width)
    const k = p.length / 3,
      c = new T.Color(leaf.color)
    for (const [i, v] of [
      a,
      m.clone().add(across),
      m.clone().add(new T.Vector3(0, leaf.width * 0.6, 0)),
      m.clone().sub(across),
      b,
    ].entries()) {
      p.push(v.x, v.y, v.z)
      const shade = [0.59, 0.89, 1.13, 0.76, 0.99][i]
      colors.push(c.r * shade, c.g * shade, c.b * shade)
    }
    idx.push(
      k,
      k + 1,
      k + 2,
      k,
      k + 2,
      k + 3,
      k + 1,
      k + 4,
      k + 2,
      k + 2,
      k + 4,
      k + 3,
    )
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(p, 3))
  g.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}
export function underplanting() {
  const rand = noise(572),
    leaves = []
  for (let i = 0; i < 66; i++) {
    const a = i * 2.399,
      cx = 0.074 * Math.cos(3 * a),
      cz = 0.071 * Math.sin(3 * a),
      r = 0.052 + rand() * 0.15,
      h = 0.048 + rand() * 0.074
    leaves.push({
      base: [cx, 0, cz] as Vec,
      middle: [
        cx + Math.cos(a) * r * 0.48,
        h,
        cz + Math.sin(a) * r * 0.48,
      ] as Vec,
      tip: [cx + Math.cos(a) * r, h * 0.72, cz + Math.sin(a) * r] as Vec,
      width: 0.0025 + rand() * 0.005,
      color: ['#6e834a', '#849653', '#526f47', '#a4a669'][i % 4],
    })
  }
  return blades(leaves)
}
export function palm(detailed: boolean) {
  const stems: ModelPiece[] = [
    [rod([0, 0, 0], [0.016, 0.49, 0.007], 0.023, 0.018, 9), '#8a7d66'],
    [
      rod([0.016, 0.49, 0.007], [0.049, 0.83, 0.015], 0.018, 0.013, 9),
      '#8b9470',
    ],
  ]
  const leaves = [],
    count = detailed ? 13 : 9
  for (let i = 0; i < count; i++) {
    const a = i * 2.399,
      x = Math.cos(a),
      z = Math.sin(a),
      r = 0.26 + (i % 3) * 0.045,
      sag = (i % 4) * 0.04
    const point = (s: number): Vec => [
      0.049 + x * r * s,
      0.82 + 0.2 * Math.sin(s * 2.7) - s * sag,
      0.015 + z * r * s,
    ]
    stems.push(
      [rod(point(0), point(0.46), 0.007, 0.004, 5), '#7d914e'],
      [rod(point(0.46), point(1), 0.004, 0.001, 5), '#7d914e'],
    )
    const leaflets = detailed ? 10 : 5
    for (let j = 1; j <= leaflets; j++) {
      const u = j / (leaflets + 1),
        b = point(u),
        w = 0.1 * Math.sin(u * Math.PI * 0.89) + 0.027
      for (const side of [-1, 1]) {
        const ex = x * 0.033 - z * side * w,
          ez = z * 0.033 + x * side * w
        leaves.push({
          base: b,
          middle: [b[0] + ex * 0.53, b[1] - 0.008, b[2] + ez * 0.53] as Vec,
          tip: [b[0] + ex, b[1] - 0.046 - w * 0.22, b[2] + ez] as Vec,
          width: detailed ? 0.009 : 0.024,
          color: ['#5c7749', '#7a9254', '#68834c'][i % 3],
        })
      }
    }
  }
  const stalk = coloredModel(stems),
    indexed = blades(leaves),
    foliage = indexed.toNonIndexed()
  const g = mergeGeometries([stalk, foliage])!
  stalk.dispose()
  indexed.dispose()
  foliage.dispose()
  return g
}
