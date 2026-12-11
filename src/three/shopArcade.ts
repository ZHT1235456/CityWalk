import * as T from 'three'
import type { Fixture } from '../types'
import type { FixturePart } from './errandModels'
import { ellipsoid, softBox } from './modelGeometry'

export function shopArcade(f: Fixture, part: FixturePart) {
  const front = f.width / 2,
    bay = f.length / 3
  const box = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: string,
  ) => part(new T.BoxGeometry(w, h, d), color, x, y, z)
  box(0, -0.66, 0, f.length, 1.32, f.width, '#b5aa95')
  box(0, 1.61, -front + 0.17, f.length, 3.22, 0.32, '#d4cbb8')
  box(0, 3.38, 0, f.length, 0.19, f.width, '#e3d9c5')
  box(0, 3.56, 0, f.length, 0.18, f.width - 0.16, '#a79a85')
  box(0, 3.11, front - 0.39, f.length - 0.08, 0.5, 0.16, '#d3c4aa')
  for (const end of [-1, 1])
    for (let k = 0; k < 10; k++)
      box(
        end * (f.length / 2 - 0.044),
        1.5,
        -1.55 + k * 0.27,
        0.09,
        2.65,
        0.075,
        '#a89981',
      )
  const awnings = ['#7e6249', '#77876c', '#a96349']
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * bay
    for (const side of [-1, 1])
      box(
        x + side * (bay * 0.5 - 0.09),
        1.62,
        0.1,
        0.17,
        3.24,
        f.width - 0.55,
        '#c6bba7',
      )
    box(x, 1.36, -0.85, bay - 0.38, 2.54, 0.07, '#405758')
    for (const u of [-0.35, -0.1, 0.17, 0.36])
      box(x + u * bay, 1.33, -0.78, 0.055, 2.6, 0.08, '#846f56')
    const door = x + bay * 0.343
    box(door, 1.14, 0.69, 0.97, 2.28, 0.08, '#657b78')
    for (const side of [-1, 1])
      box(door + side * 0.5, 1.15, 0.74, 0.055, 2.31, 0.1, '#695e4f')
    box(door, 2.31, 0.74, 1.06, 0.07, 0.1, '#695e4f')
    box(door - 0.34, 1.06, 0.81, 0.03, 0.29, 0.065, '#c8c6ae')
    for (const level of [1.22, 1.67]) {
      box(x - 0.47, level, -0.43, bay * 0.55, 0.05, 0.48, '#957653')
      for (let k = 0; k < 5; k++) {
        const tx = x - 0.47 + (k - 2) * 0.42
        if (i === 0)
          part(
            ellipsoid(0.16, 0.085, 0.094, 10),
            '#d5a96f',
            tx,
            level + 0.1,
            -0.43,
          )
        else {
          part(
            new T.CylinderGeometry(0.075, 0.061, 0.16, 10),
            i === 1 ? '#a77f60' : '#c5b59b',
            tx,
            level + 0.1,
            -0.43,
          )
          if (i === 1)
            part(
              ellipsoid(0.12, 0.13, 0.1, 10),
              '#758962',
              tx,
              level + 0.24,
              -0.43,
            )
        }
      }
    }
    box(x, 2.72, front - 0.58, bay - 0.18, 0.32, 0.4, '#cdb591')
    part(
      new T.BoxGeometry(bay - 0.24, 0.085, 0.91).rotateX(0.15),
      awnings[i],
      x,
      2.65,
      front - 0.46,
    )
    box(x, 2.48, front - 0.035, bay - 0.24, 0.19, 0.065, awnings[i])
    box(x, 2.91, -0.15, bay - 0.8, 0.055, 0.15, '#fff0ce')
    const counter = x - bay * 0.1
    box(counter, 0.42, 0.41, bay * 0.65, 0.83, 0.95, '#936d50')
    box(counter, 0.86, 0.41, bay * 0.68, 0.065, 1.02, '#e5d5ad')
    if (i === 0) {
      for (let k = 0; k < 8; k++)
        part(
          ellipsoid(0.25, 0.08, 0.075, 12).rotateY(0.25),
          '#dba965',
          counter + ((k % 4) - 1.5) * 0.45,
          0.96,
          0.19 + Math.floor(k / 4) * 0.36,
        )
    } else if (i === 1) {
      for (let k = 0; k < 5; k++) {
        const at = counter + (k - 2) * 0.43
        part(
          new T.CylinderGeometry(0.13, 0.096, 0.24, 12),
          '#b77e63',
          at,
          1.01,
          0.45,
        )
        part(
          ellipsoid(0.2, 0.24, 0.19, 12),
          k % 2 ? '#768757' : '#5b7757',
          at,
          1.23,
          0.45,
        )
        part(
          ellipsoid(0.075, 0.072, 0.08, 10),
          k % 2 ? '#e4ba70' : '#d59b99',
          at + 0.07,
          1.43,
          0.45,
        )
      }
    } else {
      box(counter + 0.45, 1.08, 0.29, 0.72, 0.4, 0.45, '#64716c')
      for (let k = 0; k < 4; k++)
        part(
          new T.CylinderGeometry(0.06, 0.048, 0.13, 12),
          '#eee1c9',
          counter - 0.78 + k * 0.16,
          0.96,
          0.68,
        )
    }
    for (const side of [-1, 1])
      box(
        x + side * (bay / 2 - 0.13),
        1.37,
        front - 0.14,
        0.1,
        2.74,
        0.12,
        '#726c5e',
      )
  }
}

export function parkSeat(part: FixturePart) {
  const box = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    c: string,
  ) => part(softBox(w, h, d, 0.014), c, x, y, z)
  box(3.36, 0.27, 2.16, 0, -0.135, 0, '#b0aa99')
  for (const x of [-0.94, 0.38]) box(0.1, 0.43, 0.49, x, 0.215, 0, '#52615e')
  for (let i = 0; i < 4; i++)
    box(1.85, 0.06, 0.105, -0.27, 0.46, -0.18 + i * 0.115, '#a27b52')
  for (const x of [-0.99, 0.43])
    box(0.07, 0.55, 0.07, x, 0.62, -0.23, '#53635e')
  for (const y of [0.66, 0.82])
    box(1.85, 0.105, 0.045, -0.27, y, -0.23, '#aa8054')
  part(
    new T.CylinderGeometry(0.115, 0.15, 0.79, 16),
    '#778e86',
    1.17,
    0.395,
    -0.12,
  )
  box(0.16, 0.045, 0.29, 1.17, 0.69, 0.005, '#c0c7bc')
  part(
    new T.CylinderGeometry(0.215, 0.16, 0.115, 24),
    '#9faeaa',
    1.17,
    0.069,
    0.23,
  )
  part(
    new T.CylinderGeometry(0.181, 0.181, 0.01, 24),
    '#709c9e',
    1.17,
    0.126,
    0.23,
  )
}

export function shopSigns(f: Fixture) {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 384
  const ctx = canvas.getContext('2d')!
  ctx.font = '600 69px "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const group = new T.Group()
  group.name = 'Shop entrances'
  const material = new T.MeshStandardMaterial({ roughness: 0.88 })
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 4
  material.map = texture
  for (const [i, label] of ['面包房', '花店', '咖啡'].entries()) {
    ctx.fillStyle = ['#66513d', '#506357', '#885b49'][i]
    ctx.fillRect(0, i * 128, 512, 128)
    ctx.fillStyle = '#f5e6c7'
    ctx.fillText(label, 256, i * 128 + 64)
    const geo = new T.PlaneGeometry(2.15, 0.54)
    const uv = geo.attributes.uv
    for (let v = 0; v < uv.count; v++) uv.setY(v, (2 - i + uv.getY(v)) / 3)
    const mesh = new T.Mesh(geo, material)
    mesh.position.set(((i - 1) * f.length) / 3, 3.115, f.width / 2 - 0.29)
    group.add(mesh)
  }
  group.position.set(f.position[0], f.position[2], -f.position[1])
  group.rotation.y = f.yaw
  return group
}
