import * as T from 'three'
import {
  coloredModel,
  ellipsoid,
  rod,
  softBox,
  type ModelPiece,
} from './modelGeometry'
import type { Fixture } from '../types'

export type FixturePart = (
  g: T.BufferGeometry,
  color: string,
  x?: number,
  y?: number,
  side?: number,
) => void

export function servicePoint(f: Fixture, part: FixturePart) {
  const w = f.width,
    l = f.length,
    h = f.height,
    front = Math.sign(f.side || (f.kind === 'market' ? 1 : -1))
  const box = (
    x: number,
    y: number,
    z: number,
    color: string,
    a: number,
    b: number,
    c: number,
    bevel = 0.008,
  ) => part(softBox(x, y, z, bevel), color, a, b, c * front)
  if (f.kind === 'locker') {
    box(l * 0.97, 0.1, w * 0.95, '#4f5a59', 0, 0.05, 0)
    box(l, h - 0.13, w * 0.93, '#657a78', 0, (h + 0.07) / 2, 0, 0.025)
    for (let col = 0; col < 4; col++)
      for (let row = 0; row < 4; row++) {
        const x = (col - 1.5) * l * 0.237,
          y = 0.28 + row * 0.35
        box(
          l * 0.224,
          0.326,
          0.032,
          (col + row) % 3 ? '#becbc5' : '#d5ddd4',
          x,
          y,
          w * 0.47,
        )
        box(
          0.069,
          0.013,
          0.009,
          '#535f5d',
          x + 0.071,
          y + 0.11,
          w * 0.492,
          0.002,
        )
      }
    box(0.23, 0.28, 0.044, '#343e3c', 0.41, 0.985, w * 0.476, 0.016)
    box(0.17, 0.13, 0.01, '#80918b', 0.41, 1.005, w * 0.498, 0.004)
    box(0.32, 0.095, 0.05, '#333c39', 0.41, 0.825, w * 0.47)
    box(l, 0.046, w, '#c5ceca', 0, h - 0.023, 0)
  } else {
    for (const x of [-1, 1])
      for (const z of [-1, 1])
        box(
          0.045,
          h - 0.07,
          0.045,
          '#52655b',
          x * (l / 2 - 0.09),
          (h - 0.07) / 2,
          z * (w / 2 - 0.085),
        )
    box(l - 0.15, 0.49, w * 0.79, '#917654', 0, 0.52, 0, 0.016)
    for (let i = 0; i < 9; i++)
      box(0.174, 0.45, 0.016, '#ad916c', (i - 4) * 0.19, 0.51, w * 0.395, 0.003)
    box(l - 0.09, 0.065, w * 0.91, '#b29b77', 0, 0.786, 0)
    for (let col = 0; col < 3; col++) {
      const x = (col - 1) * 0.53
      box(0.49, 0.085, 0.47, '#796b45', x, 0.844, -0.011)
      for (const z of [-0.22, 0.22])
        box(0.5, 0.13, 0.026, '#aa9467', x, 0.869, z)
      for (let j = 0; j < 8; j++) {
        const px = x + ((j % 4) - 1.5) * 0.1,
          pz = (Math.floor(j / 4) - 0.5) * 0.17
        part(
          ellipsoid(0.059, 0.063, 0.06, 10),
          ['#a24f37', '#6b8a46', '#dbac46'][col],
          px,
          0.916 + 0.008 * (j % 2),
          pz * front,
        )
      }
    }
    for (let i = 0; i < 9; i++) {
      const x = ((i - 4) * l) / 9,
        color = i % 2 ? '#e1d9ba' : '#607766'
      box(l / 9, 0.068, w, color, x, h - 0.035, 0, 0.005)
      box(l / 9, 0.105, 0.033, color, x, h - 0.103, w * 0.472, 0.004)
    }
  }
}

export function pickupTray() {
  const mesh = new T.Mesh(
    coloredModel([
      [softBox(0.36, 0.024, 0.43, 0.006), '#a4ada4', [0, -0.012, -0.12]],
      [softBox(0.36, 0.031, 0.017, 0.003), '#75837d', [0, -0.006, 0.087]],
      [softBox(0.022, 0.033, 0.41, 0.003), '#7f8c83', [-0.17, 0.004, -0.12]],
      [softBox(0.022, 0.033, 0.41, 0.003), '#7f8c83', [0.17, 0.004, -0.12]],
    ]),
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }),
  )
  mesh.name = 'Pickup tray'
  mesh.castShadow = mesh.receiveShadow = true
  mesh.visible = false
  return mesh
}

export function cargoModel(kind: 'parcel' | 'groceries') {
  const parts: ModelPiece[] = []
  if (kind === 'parcel') {
    parts.push(
      [softBox(0.19, 0.13, 0.13, 0.007), '#ad8257', [0, -0.062, 0]],
      [softBox(0.039, 0.132, 0.132, 0.002), '#d4bb8a', [0.014, -0.062, 0]],
      [
        new T.BoxGeometry(0.052, 0.002, 0.034),
        '#ebe6d9',
        [-0.048, 0.004, 0.016],
      ],
    )
  } else {
    const bag = new T.CylinderGeometry(0.095, 0.066, 0.15, 8).scale(
      1,
      0.98,
      0.73,
    )
    parts.push(
      [bag, '#b39868', [0, -0.145, 0]],
      [ellipsoid(0.047, 0.055, 0.036, 12), '#5e8048', [-0.028, -0.074, 0]],
      [ellipsoid(0.034, 0.052, 0.031, 12), '#889a51', [0.034, -0.069, 0.01]],
    )
    for (const z of [-0.029, 0.029]) {
      parts.push(
        [rod([-0.057, -0.079, z], [-0.022, -0.002, z], 0.005), '#917955'],
        [rod([-0.022, -0.002, z], [0.022, -0.002, z], 0.005), '#917955'],
        [rod([0.022, -0.002, z], [0.057, -0.079, z], 0.005), '#917955'],
      )
    }
  }
  const mesh = new T.Mesh(
    coloredModel(parts),
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }),
  )
  mesh.castShadow = mesh.receiveShadow = true
  mesh.name = kind === 'parcel' ? 'Parcel' : 'Grocery bag'
  return mesh
}
