import * as T from 'three'
import type { Vec } from '../types'
import {
  coloredModel,
  ellipsoid,
  profile,
  type ModelPiece,
} from './modelGeometry'

// All characters face +X, with +Y up. Taper follows arc length through each bend.
function cord(points: Vec[], radii: number[], steps = 8, sides = 6) {
  const curve = new T.CatmullRomCurve3(points.map((p) => new T.Vector3(...p)))
  const geo = new T.TubeGeometry(curve, steps, 1, sides, false)
  const vertices = geo.attributes.position,
    center = new T.Vector3(),
    p = new T.Vector3()
  for (let i = 0; i <= steps; i++) {
    const t = i / steps,
      k = t * (radii.length - 1),
      j = Math.floor(k)
    const radius = T.MathUtils.lerp(
      radii[j],
      radii[Math.min(j + 1, radii.length - 1)],
      k - j,
    )
    curve.getPointAt(t, center)
    for (let v = i * (sides + 1); v < (i + 1) * (sides + 1); v++) {
      p.fromBufferAttribute(vertices, v)
        .sub(center)
        .multiplyScalar(radius)
        .add(center)
      vertices.setXYZ(v, p.x, p.y, p.z)
    }
  }
  geo.computeVertexNormals()
  return geo
}

export function handModel(side: number, grip: boolean) {
  // Local origin is the wrist. Fingers fan across the palm; the thumb opposes them.
  const p = (x: number, y: number, z: number): Vec => [x, y, side * z]
  const pieces: ModelPiece[] = [
    [
      profile(
        [
          [-0.078, 0.03, 0.014, -0.001],
          [-0.07, 0.035, 0.015, 0.001],
          [-0.049, 0.039, 0.0175, 0.001],
          [-0.026, 0.033, 0.019, 0.002],
          [-0.009, 0.026, 0.018, 0.001],
          [0.018, 0.023, 0.018, 0],
        ],
        20,
      ),
      '#fff7ed',
    ],
    [
      ellipsoid(0.017, 0.029, 0.012, 12).rotateZ(-0.35),
      '#f7e7d5',
      p(0.024, -0.039, -0.007),
    ],
  ]
  const lengths = [0.052, 0.066, 0.071, 0.063]
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * 0.0178,
      y = -0.066 - 0.006 * Math.sin((i * Math.PI) / 3),
      l = lengths[i]
    const curl = 0.014 + (3 - i) * 0.004
    const end = p(x * 1.12, y - l * (grip ? 0.29 : 1), grip ? -0.039 : -curl)
    const tip = p(
      x * 1.11,
      y - l * (grip ? 0.55 : 0.84),
      grip ? -0.047 : -curl * 0.61,
    )
    const bent = p(
      x * 1.06,
      y - l * (grip ? 0.65 : 0.58),
      grip ? -0.023 : -0.006,
    )
    const r = i === 0 ? 0.0067 : 0.0081
    pieces.push(
      [
        cord(
          [p(x, y, 0.003), bent, tip, end],
          [r * 1.12, r * 1.02, r * 0.87, r * 0.73],
          10,
          8,
        ),
        '#ffefdd',
      ],
      [ellipsoid(r * 0.77, r * 0.62, r * 0.74, 10), '#ffefdd', end],
    )
  }
  const thumbTip = p(
    grip ? 0.018 : 0.041,
    grip ? -0.075 : -0.082,
    grip ? -0.043 : -0.03,
  )
  pieces.push(
    [
      cord(
        [
          p(0.025, -0.029, -0.005),
          p(0.042, -0.042, -0.013),
          p(0.048, -0.059, -0.023),
          thumbTip,
        ],
        [0.013, 0.012, 0.01, 0.006],
        9,
        8,
      ),
      '#fff0de',
    ],
    [ellipsoid(0.007, 0.008, 0.007, 8), '#fff0de', thumbTip],
  )
  return coloredModel(pieces, true)
}

export type Outfit = 'shirt' | 'jacket' | 'cardigan'
type Ring = [number, number, number, number]
export function jacketMaterial() {
  const m = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.94 })
  m.onBeforeCompile = (s) => {
    s.vertexShader =
      'attribute float undyed; varying vec3 clothPoint;\n' +
      s.vertexShader.replace(
        '#include <color_vertex>',
        `#include <color_vertex>
      #ifdef USE_INSTANCING_COLOR
        vColor.rgb=mix(vColor.rgb,color.rgb,undyed);
      #endif
      clothPoint=position;`,
      )
    s.fragmentShader =
      'varying vec3 clothPoint;\n' +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
      vec2 weave=vec2(clothPoint.z+.64*clothPoint.x,clothPoint.y)*vec2(350.,430.);
      vec2 filtered=1.-smoothstep(vec2(.12),vec2(.47),fwidth(weave));
      diffuseColor.rgb*=1.+.033*dot(filtered,cos(6.28318*weave));`,
      )
  }
  return m
}
export function garment(style: Outfit, fitted: boolean) {
  const width = fitted ? 0.92 : 1
  const rings: Ring[] = [
    [-0.023, 0.125, 0.171 * width, -0.003],
    [-0.011, 0.134, 0.181 * width, -0.003],
    [0.035, 0.136, 0.183 * width, -0.002],
    [0.14, 0.119, 0.166 * width, 0],
    [0.23, fitted ? 0.112 : 0.125, 0.161 * width, 0.002],
    [0.315, 0.129, 0.169 * width, 0.005],
    [0.386, 0.139, 0.18 * width, 0.007],
    [0.447, 0.132, 0.187 * width, 0.002],
    [0.487, 0.118, 0.198 * width, -0.005],
    [0.516, 0.109, 0.176 * width, -0.005],
    [0.548, 0.077, 0.108 * width, 0],
    [0.565, 0.062, 0.072, 0],
  ]
  const pieces: ModelPiece[] = [[profile(rings, 28), '#f1efea']]
  function front(y: number, z: number, lift = 0.004): Vec {
    const hi = rings.findIndex((r) => r[0] >= y)
    const a = rings[Math.max(0, hi - 1)],
      b = rings[hi < 0 ? rings.length - 1 : hi]
    const t = T.MathUtils.clamp((y - a[0]) / (b[0] - a[0] || 1), 0, 1)
    const rx = T.MathUtils.lerp(a[1], b[1], t),
      rz = T.MathUtils.lerp(a[2], b[2], t)
    return [
      T.MathUtils.lerp(a[3], b[3], t) +
        rx * Math.sqrt(Math.max(0, 1 - (z / rz) ** 2)) +
        lift,
      y,
      z,
    ]
  }
  // Tessellated panels follow the cloth instead of spanning the curved chest as a flat badge.
  const innerCloth = new Set<T.BufferGeometry>()
  function panel(
    rows: [number, number, number][],
    tone: string,
    lift = 0.005,
    undyed = false,
  ) {
    const v: number[] = [],
      idx: number[] = []
    const samples = [rows[0]]
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1],
        b = rows[i],
        n = Math.ceil((b[0] - a[0]) / 0.014)
      for (let j = 1; j <= n; j++)
        samples.push(
          a.map((x, k) => T.MathUtils.lerp(x, b[k], j / n)) as [
            number,
            number,
            number,
          ],
        )
    }
    for (const [y, left, right] of samples) {
      const n = v.length / 3
      for (let j = 0; j <= 6; j++)
        v.push(...front(y, T.MathUtils.lerp(left, right, j / 6), lift))
      if (n)
        for (let j = 0; j < 6; j++)
          idx.push(n - 7 + j, n + j, n - 6 + j, n - 6 + j, n + j, n + j + 1)
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(v, 3))
    g.setIndex(idx)
    g.computeVertexNormals()
    pieces.push([g, tone])
    if (undyed) innerCloth.add(g)
  }
  const hem = rings
    .slice(0, 3)
    .map(([y, x, z, c]): Ring => [y + 0.003, x + 0.0015, z + 0.0015, c])
  pieces.push([profile(hem, 28), '#d9d4c9'])
  const seam = (pairs: [number, number][], r: number, color: string) =>
    pieces.push([
      cord(
        pairs.map(([y, z]) => front(y, z, 0.007)),
        [r],
        Math.max(3, pairs.length * 2),
      ),
      color,
    ])
  if (style === 'cardigan') {
    panel(
      [
        [0.358, -0.006, 0.006],
        [0.447, -0.051, 0.051],
        [0.516, -0.068, 0.068],
        [0.551, -0.051, 0.051],
      ],
      '#ded4bc',
      0.006,
      true,
    )
    for (const s of [-1, 1])
      seam(
        [
          [0.03, s * 0.006],
          [0.23, s * 0.006],
          [0.357, s * 0.007],
          [0.46, s * 0.052],
          [0.555, s * 0.066],
        ],
        0.008,
        '#c3b9a6',
      )
  } else {
    if (style === 'jacket')
      panel(
        [
          [0.006, -0.03, 0.034],
          [0.11, -0.024, 0.03],
          [0.23, -0.025, 0.028],
          [0.35, -0.033, 0.034],
          [0.446, -0.043, 0.046],
          [0.513, -0.056, 0.056],
          [0.551, -0.051, 0.051],
        ],
        '#e5dcc9',
        0.006,
        true,
      )
    else
      panel(
        [
          [0.004, -0.011, 0.01],
          [0.14, -0.011, 0.01],
          [0.23, -0.011, 0.01],
          [0.386, -0.011, 0.01],
          [0.5, -0.011, 0.01],
        ],
        '#d0cabe',
      )
    for (const s of [-1, 1]) {
      const collar: [number, number, number][] = [
        [0.464, 0.059, 0.06],
        [0.505, 0.026, 0.078],
        [0.537, 0.028, 0.076],
        [0.558, 0.04, 0.066],
      ]
      if (style === 'jacket')
        seam(
          [
            [0.006, s * 0.035],
            [0.13, s * 0.028],
            [0.23, s * 0.028],
            [0.35, s * 0.035],
            [0.45, s * 0.047],
            [0.543, s * 0.062],
          ],
          0.0035,
          '#b1a99c',
        )
      panel(
        collar.map(([y, l, r]) => [y, s < 0 ? -r : l, s < 0 ? -l : r]),
        style === 'jacket' ? '#d0cbbf' : '#fff8ed',
        0.009,
      )
    }
  }
  for (const s of style === 'shirt' ? [1] : [-1, 1]) {
    const y = style === 'shirt' ? 0.32 : 0.102,
      z = s * (style === 'shirt' ? 0.071 : 0.093)
    panel(
      [
        [y - 0.018, z - 0.024, z + 0.024],
        [y, z - 0.039, z + 0.039],
        [y + 0.077, z - 0.038, z + 0.038],
      ],
      '#dfdacf',
      0.006,
    )
    seam(
      [
        [y + 0.077, z - 0.037],
        [y + 0.077, z],
        [y + 0.077, z + 0.037],
      ],
      0.003,
      '#b5aea1',
    )
  }
  for (const y of [0.074, 0.167, 0.258, 0.352, 0.443]) {
    if (style === 'jacket' || (style === 'cardigan' && y > 0.36)) continue
    pieces.push([
      ellipsoid(0.004, 0.006, 0.006, 8),
      '#d6c4a4',
      front(y, 0, 0.011),
    ])
  }
  const spans = pieces.map(([g]) => [
    g.attributes.position.count,
    Number(innerCloth.has(g)),
  ])
  const stitched = coloredModel(pieces, true),
    attribute = new Float32Array(stitched.attributes.position.count)
  let offset = 0
  for (const [count, fixed] of spans) {
    if (fixed) attribute.fill(fixed, offset, offset + count)
    offset += count
  }
  stitched.setAttribute('undyed', new T.BufferAttribute(attribute, 1))
  return stitched
}

export function clothLimb(kind: 'trousers' | 'sleeve') {
  // Each ring is a cross-section of one continuous piece of cloth from cuff to hip/shoulder.
  const rings: Ring[] =
    kind === 'trousers'
      ? [
          [-0.025, 0.065, 0.066, 0.005],
          [-0.012, 0.074, 0.071, 0.005],
          [0.008, 0.076, 0.073, 0.006],
          [0.032, 0.079, 0.074, 0.004],
          [0.062, 0.076, 0.07, -0.003],
          [0.091, 0.078, 0.074, 0.002],
          [0.16, 0.067, 0.071, 0],
          [0.28, 0.071, 0.076, -0.005],
          [0.37, 0.075, 0.077, -0.005],
          [0.43, 0.075, 0.078, 0.002],
          [0.49, 0.078, 0.077, 0.008],
          [0.54, 0.079, 0.082, 0.002],
          [0.63, 0.084, 0.086, 0],
          [0.78, 0.094, 0.091, -0.003],
          [0.92, 0.096, 0.093, -0.002],
          [1.03, 0.086, 0.089, 0],
        ]
      : [
          [0, 0.032, 0.034, 0],
          [0.075, 0.034, 0.035, 0],
          [0.105, 0.037, 0.039, 0],
          [0.14, 0.043, 0.043, -0.001],
          [0.19, 0.044, 0.045, 0.001],
          [0.25, 0.042, 0.044, 0],
          [0.36, 0.047, 0.05, 0],
          [0.43, 0.051, 0.053, 0],
          [0.5, 0.054, 0.054, -0.003],
          [0.57, 0.053, 0.053, 0],
          [0.68, 0.06, 0.063, 0.001],
          [0.84, 0.066, 0.067, 0],
          [0.97, 0.069, 0.067, 0],
          [1.045, 0.048, 0.05, 0],
          [1.085, 0.018, 0.024, 0],
        ]
  const g = profile(rings, 18)
  const colors = new Float32Array(g.attributes.position.count * 3)
  const c = new T.Color()
  for (let i = 0; i < g.attributes.position.count; i++) {
    const ring = Math.floor(i / 18),
      angle = ((i % 18) * 2 * Math.PI) / 18,
      y = rings[ring][0]
    const sideSeam = Math.abs(Math.cos(angle)) < 0.12 ? 0.94 : 1
    const hem = kind === 'trousers' ? y < 0.01 : y < 0.103
    c.set(hem ? '#d9d5ce' : '#f3f1ec').multiplyScalar(sideSeam)
    c.toArray(colors, i * 3)
  }
  g.setAttribute('color', new T.BufferAttribute(colors, 3))
  return g
}

export function enableClothBending(mesh: T.InstancedMesh) {
  for (const name of ['clothJoint', 'clothEnd'])
    mesh.geometry.setAttribute(
      name,
      new T.InstancedBufferAttribute(
        new Float32Array(mesh.instanceMatrix.count * 3),
        3,
      ).setUsage(T.DynamicDrawUsage),
    )
  const bend = (s: T.WebGLProgramParametersWithUniforms) => {
    s.vertexShader =
      `attribute vec3 clothJoint,clothEnd;
      mat3 clothFrame(float t){
        vec3 up=normalize(mix(clothJoint,clothEnd-clothJoint,smoothstep(.38,.62,t)));
        vec3 side=normalize(cross(vec3(1.,0.,0.),up));
        return mat3(cross(up,side),up,side);
      }
      ` +
      s.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
        objectNormal=clothFrame(position.y)*objectNormal;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
        float t=position.y;
        vec3 center=mix(clothJoint*(2.*t),clothJoint+(clothEnd-clothJoint)*(2.*t-1.),smoothstep(.38,.62,t));
        transformed=center+clothFrame(t)*vec3(position.x,0.,position.z);`,
        )
  }
  const material = mesh.material as T.Material
  material.onBeforeCompile = bend
  const depth = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking })
  depth.onBeforeCompile = bend
  mesh.customDepthMaterial = depth
}
