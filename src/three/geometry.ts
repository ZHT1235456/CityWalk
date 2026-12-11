import * as T from 'three'
import type { Grid, Vec, XY } from '../types'
export const point = (v: Vec, lift = 0) =>
  new T.Vector3(v[0], v[2] + lift, -v[1])
export function ground(g: Grid, e: number, n: number) {
  const x = T.MathUtils.clamp((e - g.x) / g.step, 0, g.cols - 1.00001),
    y = T.MathUtils.clamp((n - g.y) / g.step, 0, g.rows - 1.00001)
  const i = Math.floor(x),
    j = Math.floor(y),
    u = x - i,
    v = y - j,
    o = j * g.cols + i,
    a = g.values
  return u + v <= 1
    ? a[o] * (1 - u - v) + a[o + 1] * u + a[o + g.cols] * v
    : a[o + g.cols + 1] * (u + v - 1) +
        a[o + 1] * (1 - v) +
        a[o + g.cols] * (1 - u)
}
export function noise(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (1664525 * s + 1013904223) >>> 0
    return s / 4294967296
  }
}
export const material = (color: T.ColorRepresentation, roughness = 0.82) =>
  new T.MeshStandardMaterial({ color, roughness })
export interface Placement {
  p: [number, number, number]
  s: [number, number, number]
  yaw?: number
  roll?: number
  tilt?: number
  color?: T.ColorRepresentation
}
export function* placementTiles<P extends Placement>(
  items: P[],
  width: number,
) {
  const tiles = new Map<string, P[]>()
  for (const item of items) {
    const key =
      Math.floor(item.p[0] / width) + ',' + Math.floor(item.p[2] / width)
    const batch = tiles.get(key)
    if (batch) batch.push(item)
    else tiles.set(key, [item])
  }
  for (const batch of tiles.values()) {
    const center = new T.Vector3()
    for (const item of batch) center.add(new T.Vector3(...item.p))
    center.divideScalar(batch.length)
    const local = batch.map((item) => ({
      ...item,
      p: [
        item.p[0] - center.x,
        item.p[1] - center.y,
        item.p[2] - center.z,
      ] as Placement['p'],
    }))
    yield { center, local }
  }
}
export function instances(
  group: T.Object3D,
  geo: T.BufferGeometry,
  mat: T.Material,
  items: Placement[],
  shadow = true,
) {
  const mesh = new T.InstancedMesh(geo, mat, items.length),
    obj = new T.Object3D()
  items.forEach((v, i) => {
    obj.position.set(...v.p)
    obj.scale.set(...v.s)
    obj.rotation.set(v.roll ?? 0, v.yaw ?? 0, v.tilt ?? 0, 'YXZ')
    obj.updateMatrix()
    mesh.setMatrixAt(i, obj.matrix)
    if (v.color !== undefined) mesh.setColorAt(i, new T.Color(v.color))
  })
  mesh.castShadow = shadow
  mesh.receiveShadow = true
  mesh.computeBoundingSphere()
  group.add(mesh)
  return mesh
}
export function meshFrom(
  pos: number[],
  idx: number[],
  uv: number[],
  mat: T.Material,
) {
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  if (uv.length) g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  g.computeVertexNormals()
  const mesh = new T.Mesh(g, mat)
  mesh.receiveShadow = true
  return mesh
}
export function labelTexture(text: string, small = '', light = false) {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = small ? 128 : 72
  const c = canvas.getContext('2d')!
  c.fillStyle = light ? '#ece9dc' : '#26302e'
  c.fillRect(0, 0, 512, canvas.height)
  c.fillStyle = light ? '#3b4b46' : '#f2f2e5'
  c.font = '600 36px "Microsoft YaHei", sans-serif'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.fillText(text, 256, small ? 46 : 36, 488)
  if (small) {
    c.font = '19px "Segoe UI", sans-serif'
    c.fillText(small, 256, 92, 492)
  }
  const t = new T.CanvasTexture(canvas)
  t.colorSpace = T.SRGBColorSpace
  return t
}
export function contains(ring: XY[], x: number, y: number) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i],
      b = ring[j]
    if (
      a[1] > y !== b[1] > y &&
      x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]
    )
      inside = !inside
  }
  return inside
}
export function disposeGraph(root: T.Object3D) {
  const geo = new Set<T.BufferGeometry>(),
    mats = new Set<T.Material>(),
    textures = new Set<T.Texture>()
  root.traverse((node) => {
    const m = node as T.Mesh
    if (m instanceof T.InstancedMesh) m.dispose()
    if (m.geometry) geo.add(m.geometry)
    const materials = ([] as T.Material[]).concat(m.material || [])
    if (m.customDepthMaterial) materials.push(m.customDepthMaterial)
    if (m.customDistanceMaterial) materials.push(m.customDistanceMaterial)
    for (const mat of materials) {
      mats.add(mat)
      for (const v of Object.values(mat))
        if (v instanceof T.Texture) textures.add(v)
    }
  })
  geo.forEach((g) => g.dispose())
  mats.forEach((m) => m.dispose())
  textures.forEach((t) => t.dispose())
}
