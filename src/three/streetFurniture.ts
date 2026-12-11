import * as T from 'three'
import type { Vec } from '../types'
import { instances, placementTiles, type Placement } from './geometry'
import {
  coloredModel,
  ellipsoid,
  rod,
  softBox,
  type ModelPiece,
} from './modelGeometry'

// Vehicle sections are ordered from the rear to the nose, along local +X.
function coachwork(sections: [number, number, number, number, number][]) {
  const p: number[] = [],
    indices: number[] = []
  sections.forEach(([x, bottom, top, sill, roof], i) => {
    const ring = [
      [bottom, sill * 0.87],
      [bottom + 0.1, sill],
      [top - 0.065, roof],
      [top, roof * 0.79],
      [top, -roof * 0.79],
      [top - 0.065, -roof],
      [bottom + 0.1, -sill],
      [bottom, -sill * 0.87],
    ]
    for (let j = 0; j < 8; j++) {
      p.push(x, ...ring[j])
      if (i) {
        const a = (i - 1) * 8 + j,
          b = (i - 1) * 8 + ((j + 1) % 8)
        indices.push(a, a + 8, b, b, a + 8, b + 8)
      }
    }
  })
  const last = (sections.length - 1) * 8
  for (let i = 1; i < 7; i++)
    indices.push(0, i, i + 1, last, last + i + 1, last + i)
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(p, 3))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

function streetDetails(
  group: T.Group,
  near: T.BufferGeometry,
  far: T.BufferGeometry,
  mat: T.Material,
  placed: Placement[],
) {
  for (const { center, local } of placementTiles(placed, 120)) {
    const lod = new T.LOD(),
      high = new T.Group(),
      low = new T.Group()
    lod.position.copy(center)
    instances(high, near, mat, local)
    instances(low, far, mat, local, false)
    lod.addLevel(high, 0)
    lod.addLevel(low, 108, 0.1)
    group.add(lod)
  }
}

function vehicle(group: T.Group, placed: Placement[]) {
  const body = coachwork([
    [-2.16, 0.33, 0.7, 0.75, 0.77],
    [-1.98, 0.26, 0.82, 0.89, 0.84],
    [-1.62, 0.25, 0.89, 0.91, 0.87],
    [0.8, 0.25, 0.86, 0.91, 0.86],
    [1.76, 0.25, 0.76, 0.87, 0.8],
    [2.13, 0.32, 0.65, 0.76, 0.7],
  ])
  const paint = new T.MeshStandardMaterial({
    color: 'white',
    metalness: 0.54,
    roughness: 0.28,
  })
  instances(group, body, paint, placed)
  const glazing = coachwork([
    [-1.46, 0.81, 0.9, 0.78, 0.72],
    [-0.91, 0.8, 1.34, 0.82, 0.68],
    [-0.56, 0.8, 1.43, 0.82, 0.66],
    [0.48, 0.8, 1.4, 0.81, 0.65],
    [1.17, 0.8, 0.88, 0.77, 0.72],
  ])
  instances(
    group,
    glazing,
    new T.MeshStandardMaterial({
      color: '#36505b',
      metalness: 0.38,
      roughness: 0.18,
    }),
    placed.map((o) => ({ ...o, color: undefined })),
  )
  const pieces: ModelPiece[] = [
    [softBox(1.18, 0.065, 1.25, 0.03), '#a7b1b3', [-0.09, 1.418, 0]],
    [softBox(0.09, 0.16, 0.93, 0.035), '#273039', [2.1, 0.48, 0]],
    [softBox(0.08, 0.12, 0.42, 0.015), '#abb9bd', [2.15, 0.41, 0]],
    [softBox(0.07, 0.11, 0.46, 0.02), '#9ba8ad', [-2.14, 0.49, 0]],
  ]
  for (const side of [-1, 1]) {
    pieces.push(
      [
        rod([-0.14, 0.84, side * 0.83], [-0.17, 1.41, side * 0.645], 0.034),
        '#29373a',
      ],
      [
        rod([-0.93, 1.32, side * 0.67], [-1.42, 0.85, side * 0.78], 0.041),
        '#7d898c',
      ],
      [
        rod([0.49, 1.39, side * 0.65], [1.15, 0.86, side * 0.75], 0.03),
        '#a8b1b0',
      ],
      [ellipsoid(0.135, 0.07, 0.08), '#56696c', [0.72, 1.01, side * 0.91]],
      [softBox(0.17, 0.027, 0.035, 0.009), '#b8c1bd', [0.1, 0.79, side * 0.89]],
      [
        softBox(0.17, 0.027, 0.035, 0.009),
        '#b8c1bd',
        [-0.87, 0.79, side * 0.89],
      ],
      [softBox(0.07, 0.088, 0.32, 0.027), '#e7f4ea', [2.075, 0.63, side * 0.6]],
      [
        softBox(0.085, 0.092, 0.32, 0.022),
        '#ae3c32',
        [-2.125, 0.69, side * 0.61],
      ],
    )
    for (const x of [-1.35, 1.37]) {
      const wheel = (r: number, z: number, w: number, c: string) =>
        pieces.push([
          new T.CylinderGeometry(r, r, w, 16).rotateX(Math.PI / 2),
          c,
          [x, 0.33, z * side],
        ])
      wheel(0.328, 0.849, 0.2, '#282c2e')
      wheel(0.211, 0.956, 0.018, '#9ba9aa')
      wheel(0.144, 0.971, 0.018, '#414d53')
      for (let k = 0; k < 5; k++) {
        const a = (k * Math.PI * 2) / 5
        pieces.push([
          rod(
            [x, 0.33, side * 0.986],
            [x + 0.17 * Math.cos(a), 0.33 + 0.17 * Math.sin(a), side * 0.986],
            0.014,
            0.021,
            5,
          ),
          '#b0bbbc',
        ])
      }
    }
  }
  const distant: ModelPiece[] = []
  for (const side of [-1, 1]) {
    for (const x of [-1.35, 1.37])
      distant.push([
        new T.CylinderGeometry(0.328, 0.328, 0.18, 8).rotateX(Math.PI / 2),
        '#303638',
        [x, 0.33, side * 0.85],
      ])
    distant.push(
      [
        new T.BoxGeometry(0.07, 0.09, 0.31),
        '#e4eee4',
        [2.07, 0.63, side * 0.6],
      ],
      [
        new T.BoxGeometry(0.07, 0.09, 0.31),
        '#a44137',
        [-2.12, 0.69, side * 0.61],
      ],
    )
  }
  streetDetails(
    group,
    coloredModel(pieces),
    coloredModel(distant),
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.52 }),
    placed.map((o) => ({ ...o, color: undefined })),
  )
}

export function streetscape(
  group: T.Group,
  cars: Placement[],
  lights: Placement[],
  signals: Placement[],
  benches: Placement[],
  bins: Placement[],
  nightfall: T.IUniform<number> = { value: 0 },
) {
  const mat = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.68,
    metalness: 0.17,
  })
  vehicle(group, cars)
  const lamp: ModelPiece[] = [
    [softBox(0.32, 0.1, 0.32, 0.035), '#807d70', [0, 0.05, 0]],
    [rod([0, 0.08, 0], [0, 1.03, 0], 0.1, 0.077), '#495957'],
    [rod([0, 0.99, 0], [0, 5.47, 0], 0.074, 0.045), '#718281'],
    [rod([0, 5.45, 0], [0.29, 5.82, 0], 0.048, 0.043), '#7d8b86'],
    [rod([0.29, 5.82, 0], [1.13, 6.02, 0], 0.045, 0.034), '#7d8b86'],
    [ellipsoid(0.37, 0.088, 0.155), '#546261', [1.12, 6.0, 0]],
    [ellipsoid(0.28, 0.029, 0.12), '#e3e3c8', [1.15, 5.949, 0]],
  ]
  const farLamp = coloredModel([
    [rod([0, 0, 0], [0, 5.52, 0], 0.087, 0.043, 5), '#74817b'],
    [rod([0, 5.5, 0], [1.16, 6.0, 0], 0.048, 0.032, 5), '#75847f'],
    [new T.BoxGeometry(0.62, 0.1, 0.23), '#89948b', [1.12, 5.98, 0]],
    [new T.BoxGeometry(.49, .035, .18), '#e3e3c8', [1.12, 5.918, 0]],
  ])
  const lantern = mat.clone()
  lantern.onBeforeCompile = (shader) => {
    shader.uniforms.nightfall = nightfall
    shader.fragmentShader = 'uniform float nightfall;\n' + shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
       float lens=smoothstep(.62,.73,min(vColor.r,vColor.g));
       totalEmissiveRadiance+=vec3(2.45,1.58,.73)*nightfall*lens;`,
    )
  }
  streetDetails(group, coloredModel(lamp), farLamp, lantern, lights)
  const signal: ModelPiece[] = [
    [rod([0, 0, 0], [0, 3.53, 0], 0.084, 0.054), '#62716c'],
    [softBox(0.32, 0.89, 0.23, 0.065), '#35413e', [0, 3.12, 0.045]],
    [new T.CylinderGeometry(0.15, 0.19, 0.12, 10), '#8a8980', [0, 0.06, 0]],
  ]
  for (const [j, c] of ['#d45e4c', '#a89049', '#3c6c5b'].entries()) {
    const h = 3.39 - j * 0.265
    signal.push(
      [
        new T.CylinderGeometry(0.093, 0.093, 0.028, 14).rotateX(Math.PI / 2),
        c,
        [0, h, 0.175],
      ],
      [
        new T.CylinderGeometry(
          0.113,
          0.114,
          0.106,
          12,
          1,
          true,
          -Math.PI / 2,
          Math.PI,
        ).rotateX(Math.PI / 2),
        '#35423d',
        [0, h, 0.217],
      ],
    )
  }
  streetDetails(
    group,
    coloredModel(signal),
    coloredModel([
      [rod([0, 0, 0], [0, 3.52, 0], 0.082, 0.052, 5), '#68756c'],
      [new T.BoxGeometry(0.31, 0.87, 0.23), '#394440', [0, 3.12, 0.05]],
      [new T.BoxGeometry(0.15, 0.15, 0.026), '#bd5a49', [0, 3.39, 0.18]],
    ]),
    mat,
    signals,
  )
  const bench: ModelPiece[] = []
  for (const x of [-0.71, 0.71]) {
    bench.push(
      [rod([x, 0.045, -0.24], [x, 0.43, -0.17], 0.035), '#435652'],
      [rod([x, 0.045, 0.23], [x, 0.43, 0.16], 0.035), '#435652'],
      [rod([x, 0.35, -0.15], [x, 0.83, -0.28], 0.028), '#465950'],
      [softBox(0.12, 0.045, 0.59, 0.014), '#56625e', [x, 0.032, 0]],
    )
  }
  for (let i = 0; i < 5; i++)
    bench.push([
      softBox(1.92, 0.052, 0.085, 0.014),
      i % 2 ? '#a47850' : '#936c48',
      [0, 0.45, -0.19 + i * 0.095],
    ])
  for (let i = 0; i < 3; i++)
    bench.push([
      softBox(1.92, 0.082, 0.047, 0.012).rotateX(-0.18),
      '#a17850',
      [0, 0.61 + i * 0.105, -0.22 - i * 0.02],
    ])
  instances(group, coloredModel(bench), mat, benches)
  const bin: ModelPiece[] = [
    [new T.CylinderGeometry(0.227, 0.213, 0.73, 16), '#566866', [0, 0.395, 0]],
    [new T.CylinderGeometry(0.238, 0.244, 0.043, 16), '#a6aaa0', [0, 0.78, 0]],
    [new T.CylinderGeometry(0.176, 0.176, 0.015, 16), '#283d37', [0, 0.807, 0]],
  ]
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6,
      x = Math.cos(a) * 0.216,
      z = Math.sin(a) * 0.216
    bin.push([rod([x, 0.1, z], [x, 0.72, z], 0.011, 0.011, 5), '#85918a'])
  }
  instances(group, coloredModel(bin), mat, bins)
}

export const streetPlacement = (p: Vec, yaw = 0): Placement => ({
  p,
  s: [1, 1, 1],
  yaw,
})
