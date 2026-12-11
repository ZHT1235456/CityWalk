import * as T from 'three'
import { insideFootprint, type BuildingEnvelope } from './roofscape'
import type { Planting } from './trees'
import type { Circuit, XY } from '../types'

const azimuth = -1.23,
  elevation = 0.32,
  distance = 24
const directions = [0, 0.55, -0.55, 1.1, -1.1, 1.73, -1.73, Math.PI]

function segmentDistance(x: number, n: number, a: XY, b: XY) {
  const dx = b[0] - a[0],
    dn = b[1] - a[1]
  const t = T.MathUtils.clamp(
    ((x - a[0]) * dx + (n - a[1]) * dn) / (dx * dx + dn * dn || 1),
    0,
    1,
  )
  return Math.hypot(x - a[0] - t * dx, n - a[1] - t * dn)
}

// Keep the robot visible from a moving, oblique camera. Under the shopping
// arcade the usable sightline can run horizontally beneath a raised building.
export class StreetCamera {
  private previous = new T.Vector3(Infinity, 0, 0)
  private focus = new T.Vector3()
  private lookOffset = new T.Vector3()
  private framing = new T.Vector3()
  private direction = new T.Vector3()
  private nearby: BuildingEnvelope[] = []
  private trees: { x: number; y: number; z: number; r: number; ry: number }[] =
    []
  private allTrees: typeof this.trees
  private preferredYaw = azimuth
  private preferredPitch = elevation
  private length = distance
  private yaw = azimuth
  private pitch = elevation
  private goalYaw = azimuth
  private goalPitch = elevation
  private goalLength = distance
  private actualLength = distance
  private automatic = true
  private shop?: { a: XY; b: XY; yaw: number }
  private bridges: BuildingEnvelope[]
  constructor(
    private buildings: BuildingEnvelope[],
    plantings: Planting[],
    frontage: Circuit['frontage'],
  ) {
    const shop = buildings.find((b) => b.area.id === frontage?.building)
    if (shop && frontage) {
      const ring = shop.area.ring,
        a = ring[(frontage.edge + 1) % ring.length],
        b = ring[frontage.edge]
      this.shop = { a, b, yaw: Math.atan2(b[1] - a[1], b[0] - a[0]) }
    }
    this.bridges = buildings.filter(
      (b) => b.area.base && b.area.kind === 'service',
    )
    this.allTrees = plantings.map(({ p, s, palm }) => ({
      x: p[0],
      z: p[2],
      y: p[1] + s[1] * (palm ? 0.82 : 0.76),
      r: s[0] * (palm ? 0.43 : 0.51) + 0.65,
      ry: s[1] * (palm ? 0.23 : 0.39) + 0.62,
    }))
  }
  reset() {
    this.automatic = true
    this.preferredYaw = azimuth
    this.preferredPitch = elevation
    this.length = distance
    this.previous.x = Infinity
  }
  adopt(offset: T.Vector3) {
    this.automatic = false
    offset.add(this.lookOffset)
    this.length = T.MathUtils.clamp(offset.length(), 3.2, 55)
    this.preferredYaw = Math.atan2(offset.x, offset.z)
    this.preferredPitch = T.MathUtils.clamp(
      Math.asin(offset.y / offset.length()),
      0.06,
      1.3,
    )
    this.yaw = this.preferredYaw
    this.pitch = this.preferredPitch
    this.actualLength = this.length
    this.previous.x = Infinity
  }
  private frameFrontage(x: number, n: number) {
    if (!this.shop || !this.automatic) return
    const { a, b, yaw } = this.shop
    const near = 1 - T.MathUtils.smoothstep(segmentDistance(x, n, a, b), 4, 33)
    let clearance = Infinity
    if (near > 0)
      for (const roof of this.bridges) {
        if (insideFootprint(roof, x, n)) {
          clearance = 0
          break
        }
        const ring = roof.area.ring
        for (let i = 0; i < ring.length; i++)
          clearance = Math.min(
            clearance,
            segmentDistance(x, n, ring[i], ring[(i + 1) % ring.length]),
          )
      }
    const covered = 1 - T.MathUtils.smoothstep(clearance, 1, 12)
    const frontage = near * (1-covered)
    this.framing.set(-Math.sin(yaw)*3.15*frontage,
      1.18*(1-near)+3.5*frontage+.25*covered*near, -Math.cos(yaw)*3.15*frontage)
    const toward = yaw - 0.69
    this.preferredYaw =
      azimuth +
      Math.atan2(Math.sin(toward - azimuth), Math.cos(toward - azimuth)) * near
    this.preferredPitch = T.MathUtils.lerp(
      elevation,
      T.MathUtils.lerp(0.57, 0.12, covered),
      near,
    )
    this.length = T.MathUtils.lerp(
      distance,
      T.MathUtils.lerp(36, 17, covered),
      near,
    )
  }
  private heading(yaw: number, pitch: number) {
    return this.direction.set(
      Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      Math.cos(yaw) * Math.cos(pitch),
    )
  }
  private clear(yaw: number, pitch: number) {
    const ray = this.heading(yaw, pitch),
      p = this.focus
    let limit = this.length
    for (const b of this.nearby) {
      // Restrict samples to the part of the ray inside this building's bounds.
      let lo = 0.35,
        hi = limit
      for (const [v, d, min, max] of [
        [p.x, ray.x, b.west, b.east],
        [-p.z, -ray.z, b.south, b.north],
        [p.y, ray.y, b.bottom - 0.85, b.top + 0.85],
      ]) {
        if (Math.abs(d) < 0.0001) {
          if (v < min || v > max) {
            hi = -1
            break
          }
        } else {
          const a = (min - v) / d,
            z = (max - v) / d
          lo = Math.max(lo, Math.min(a, z))
          hi = Math.min(hi, Math.max(a, z))
        }
      }
      if (lo > hi) continue
      const steps = Math.max(1, Math.ceil((hi - lo) / 0.72))
      for (let i = 0; i <= steps; i++) {
        const t = lo + ((hi - lo) * i) / steps
        if (insideFootprint(b, p.x + ray.x * t, -p.z - ray.z * t)) {
          limit = Math.min(limit, Math.max(0.5, t - 0.82))
          break
        }
      }
    }
    for (const tree of this.trees) {
      const vertical = tree.r / tree.ry
      const x = tree.x - p.x,
        y = (tree.y - p.y) * vertical,
        z = tree.z - p.z
      const dy = ray.y * vertical,
        a = ray.x * ray.x + dy * dy + ray.z * ray.z
      const t = (x * ray.x + y * dy + z * ray.z) / a
      const d = x * x + y * y + z * z - a * t * t
      if (t > 1 && t < limit + tree.r && d < tree.r * tree.r)
        limit = Math.min(
          limit,
          Math.max(0.5, t - Math.sqrt((tree.r * tree.r - d) / a) - 0.5),
        )
    }
    return limit
  }
  place(
    center: T.Vector3,
    eye: T.Vector3,
    target: T.Vector3,
    dt: number,
    jump: boolean,
  ) {
    this.focus.copy(center)
    this.focus.y += 0.46
    if (jump || this.previous.distanceToSquared(center) > 0.8) {
      this.previous.copy(center)
      const x = center.x,
        n = -center.z
      this.frameFrontage(x, n)
      const r = this.length + 4
      this.nearby = this.buildings.filter(
        (b) =>
          b.west < x + r &&
          b.east > x - r &&
          b.south < n + r &&
          b.north > n - r,
      )
      this.trees = this.allTrees.filter(
        (b) => Math.abs(b.x - x) < r && Math.abs(b.z + n) < r,
      )
      const lastYaw = this.goalYaw
      let best = -Infinity
      for (const pitch of [this.preferredPitch, 0.22, 0.074]) {
        for (const turn of directions) {
          const yaw = this.preferredYaw + turn,
            visible = this.clear(yaw, pitch)
          const score =
            visible -
            Math.abs(turn) * 1.4 -
            Math.abs(this.preferredPitch - pitch) * 11 -
            (jump ? 0 : 1.65 * (1 - Math.cos(yaw - lastYaw)))
          if (score > best) {
            best = score
            this.goalYaw = yaw
            this.goalPitch = pitch
            this.goalLength = visible
          }
          if (
            turn === 0 &&
            pitch === this.preferredPitch &&
            visible >= this.length - 0.01
          )
            break
        }
        if (best >= this.length - 0.01) break
      }
    }
    const mix = jump ? 1 : 1 - Math.exp(-dt * 3.4)
    this.yaw +=
      Math.atan2(
        Math.sin(this.goalYaw - this.yaw),
        Math.cos(this.goalYaw - this.yaw),
      ) * mix
    this.pitch += (this.goalPitch - this.pitch) * mix
    this.actualLength = Math.min(
      this.clear(this.yaw, this.pitch),
      this.actualLength + (this.goalLength - this.actualLength) * mix,
    )
    this.lookOffset.lerp(this.framing,mix)
    target.copy(this.focus).addScaledVector(this.lookOffset, Math.min(1,this.actualLength/16))
    eye
      .copy(this.focus)
      .addScaledVector(this.heading(this.yaw, this.pitch), this.actualLength)
  }
}
