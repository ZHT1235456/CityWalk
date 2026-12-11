import * as T from 'three'
import type { City, Fixture, Vec } from '../types'
import { ground } from './geometry'

// The deck is the mapped route's dense height profile. Imported routes keep their
// own order and elevations, even when they share its first point.
function matchesDeck(path: Vec[], deck: Vec[]) {
  if (path.length < 2 || !deck.length) return false
  const close = (a: Vec, b: Vec) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.06 && Math.abs(a[2] - b[2]) < 0.09
  if (
    !close(path[0], deck[0]) ||
    !close(path[path.length - 1], deck[deck.length - 1])
  )
    return false
  let j = 0
  for (const waypoint of path) {
    while (j < deck.length && !close(waypoint, deck[j])) j++
    if (j === deck.length) return false
  }
  return true
}

export function routeSurface(
  path: Vec[],
  city: City,
  fixtures: Fixture[],
  cityWalk: boolean,
): Vec[] {
  if (cityWalk && city.deck && matchesDeck(path, city.deck.path))
    return city.deck.path
  const steps = fixtures.filter((o) => o.kind === 'step')
  const limits = steps.flatMap((o) => [
    o.station - o.length / 2,
    o.station + o.length / 2,
  ])
  const result: Vec[] = []
  let station = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i]
    const dx = b[0] - a[0],
      dn = b[1] - a[1],
      length = Math.hypot(dx, dn)
    if (length < 0.001) continue
    const cuts = [0, length]
    for (let s = 1.5; s < length; s += 1.5) cuts.push(s)
    for (const edge of limits)
      if (edge > station && edge < station + length) cuts.push(edge - station)
    cuts.sort((x, y) => x - y)
    const clearanceA = a[2] - ground(city.dem, a[0], a[1])
    const clearanceB = b[2] - ground(city.dem, b[0], b[1])
    for (let j = 1; j < cuts.length; j++) {
      if (cuts[j] - cuts[j - 1] < 0.0001) continue
      const mid = station + (cuts[j] + cuts[j - 1]) / 2
      const step = steps.find((o) => Math.abs(mid - o.station) < o.length / 2)
      for (const dist of [cuts[j - 1], cuts[j]]) {
        const t = dist / length,
          x = a[0] + dx * t,
          n = a[1] + dn * t
        const z = step
          ? step.position[2] + step.height
          : ground(city.dem, x, n) + T.MathUtils.lerp(clearanceA, clearanceB, t)
        const last = result[result.length - 1]
        if (!last || Math.hypot(x - last[0], n - last[1], z - last[2]) > 0.0001)
          result.push([x, n, z])
      }
    }
    station += length
  }
  return result
}

const vertex = `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute vec2 edgeNormal;
  uniform float halfWidth;
  varying vec2 lane;
  void main() {
    lane = uv;
    vec3 p = position;
    p.xz += edgeNormal * uv.x * halfWidth;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    #include <logdepthbuf_vertex>
  }`
const fragment = `
  #include <logdepthbuf_pars_fragment>
  uniform vec3 bed, rim, arrow;
  uniform float repeatLength, clockPhase, strength;
  varying vec2 lane;
  void main() {
    #include <logdepthbuf_fragment>
    float lateral = abs(lane.x);
    float lateralAA = clamp(fwidth(lane.x), .012, .24);
    float phase = lane.y / repeatLength - clockPhase;
    // The centre tip sits farther along the route than either wing.
    float chevronPhase = phase + lateral * .27;
    float signedDistance = fract(chevronPhase + .5) - .5;
    float aa = clamp(fwidth(phase), .004, .10);
    float wings = 1. - smoothstep(.76, .93, lateral);
    float chevron = (1. - smoothstep(.055-aa*.45, .065+aa, abs(signedDistance))) * wings;
    float wake = (1. - smoothstep(.06, .32, -signedDistance)) * step(signedDistance, 0.) * wings;
    float border = smoothstep(.78-lateralAA, .91, lateral);
    vec3 ink = mix(bed, rim, .21 * wake + .78 * border);
    ink = mix(ink, arrow, chevron);
    float alpha = (.43 + .32 * border + .18 * wake + .54 * chevron) * strength;
    alpha *= 1. - smoothstep(1.-lateralAA, 1., lateral);
    gl_FragColor = vec4(ink, clamp(alpha, 0., 1.));
    #include <colorspace_fragment>
  }`

export class RouteFlow {
  private geometry = new T.BufferGeometry()
  private positions!: T.BufferAttribute
  private normals!: T.BufferAttribute
  private uv!: T.BufferAttribute
  private capacity = 0
  private uniforms
  private mesh: T.Mesh

  constructor(
    group: T.Group,
    private local: boolean,
  ) {
    this.uniforms = {
      halfWidth: { value: 0.18 },
      repeatLength: { value: 1.4 },
      clockPhase: { value: 0 },
      strength: { value: local ? 1 : 0.96 },
      bed: { value: new T.Color(local ? '#db702f' : '#aa6442') },
      rim: { value: new T.Color(local ? '#ffae61' : '#f39659') },
      arrow: { value: new T.Color(local ? '#ffe5a4' : '#ffdc96') },
    }
    const mat = new T.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: vertex,
      fragmentShader: fragment,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      toneMapped: false,
      forceSinglePass: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    })
    this.mesh = new T.Mesh(this.geometry, mat)
    this.mesh.name = local ? 'Selected trajectory flow' : 'Global route flow'
    this.mesh.renderOrder = local ? 3 : 2
    this.mesh.frustumCulled = false
    group.add(this.mesh)
  }

  private reserve(size: number) {
    if (size <= this.capacity) return
    this.capacity = Math.max(32, 2 ** Math.ceil(Math.log2(size)))
    // Dispose the old GPU buffers when growing the reusable route buffer.
    this.geometry.dispose()
    this.positions = new T.BufferAttribute(
      new Float32Array(this.capacity * 6),
      3,
    ).setUsage(T.DynamicDrawUsage)
    this.normals = new T.BufferAttribute(
      new Float32Array(this.capacity * 4),
      2,
    ).setUsage(T.DynamicDrawUsage)
    this.uv = new T.BufferAttribute(
      new Float32Array(this.capacity * 4),
      2,
    ).setUsage(T.DynamicDrawUsage)
    this.geometry.setAttribute('position', this.positions)
    this.geometry.setAttribute('edgeNormal', this.normals)
    this.geometry.setAttribute('uv', this.uv)
    const indices = []
    for (let i = 0; i < this.capacity - 1; i++) {
      const j = 2 * i
      indices.push(j, j + 1, j + 2, j + 1, j + 3, j + 2)
    }
    this.geometry.setIndex(indices)
  }

  setPath(path: Vec[], startStation = 0) {
    this.mesh.visible = path.length > 1
    if (path.length < 2) return
    this.reserve(path.length)
    let station = startStation,
      nx = 0,
      nz = 0
    for (let i = 0; i < path.length; i++) {
      const p = path[i],
        previous = path[Math.max(0, i - 1)]
      const dx = p[0] - previous[0],
        dn = p[1] - previous[1],
        length = Math.hypot(dx, dn)
      if (length > 0.0001) {
        nx = dn / length
        nz = dx / length
      }
      station += length
      let j = i + 1
      while (
        j < path.length &&
        Math.hypot(path[j][0] - p[0], path[j][1] - p[1]) < 0.0001
      )
        j++
      let nextX = nx,
        nextZ = nz
      if (j < path.length) {
        const ex = path[j][0] - p[0],
          en = path[j][1] - p[1],
          span = Math.hypot(ex, en)
        nextX = en / span
        nextZ = ex / span
      }
      if (nx === 0 && nz === 0) {
        nx = nextX
        nz = nextZ
      }
      const mx = nx + nextX,
        mz = nz + nextZ
      const denom = Math.max(0.65, mx * nextX + mz * nextZ)
      const reverse = mx * mx + mz * mz < 0.01
      for (let side = 0; side < 2; side++) {
        const k = i * 2 + side
        this.positions.setXYZ(
          k,
          p[0],
          p[2] + (this.local ? 0.0075 : 0.004),
          -p[1],
        )
        this.normals.setXY(
          k,
          reverse ? nextX : mx / denom,
          reverse ? nextZ : mz / denom,
        )
        this.uv.setXY(k, side * 2 - 1, station)
      }
    }
    this.geometry.setDrawRange(0, (path.length - 1) * 6)
    for (const attr of [this.positions, this.normals, this.uv]) {
      attr.clearUpdateRanges()
      attr.addUpdateRange(0, path.length * 2 * attr.itemSize)
      attr.needsUpdate = true
    }
  }

  animate(time: number, metersPerPixel: number, reducedMotion: boolean) {
    this.uniforms.halfWidth.value = Math.max(
      this.local ? 0.085 : 0.2,
      metersPerPixel * (this.local ? 2.4 : 4.8),
    )
    this.uniforms.repeatLength.value = Math.max(
      this.local ? 0.78 : 1.32,
      metersPerPixel * (this.local ? 19 : 32),
    )
    this.uniforms.clockPhase.value = reducedMotion
      ? 0
      : time * (this.local ? 0.94 : 0.66)
  }
}
