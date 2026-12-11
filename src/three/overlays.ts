import * as T from 'three'
import { modelName } from './robot'
import { disposeGraph, point } from './geometry'
import { RouteFlow, routeSurface } from './routeFlow'
import { courseFixtures } from './courseFixtures'
import type { PortraitSet } from './portraits'
import { Pedestrians } from './pedestrians'
import type { GroundSurface } from './groundSurface'
import type { City, Frame, Layer, Vec } from '../types'

class LinePool {
  private geo = new T.BufferGeometry()
  private pos: T.Float32BufferAttribute
  constructor(
    group: T.Group,
    color: string,
    private capacity = 4600,
    opacity = 1,
  ) {
    this.pos = new T.Float32BufferAttribute(new Float32Array(capacity * 3), 3)
    this.pos.setUsage(T.DynamicDrawUsage)
    this.geo.setAttribute('position', this.pos)
    this.geo.setDrawRange(0, 0)
    const line = new T.LineSegments(
      this.geo,
      new T.LineBasicMaterial({
        color,
        transparent: opacity < 1,
        opacity,
        depthWrite: false,
      }),
    )
    line.frustumCulled = false
    line.renderOrder = 4
    group.add(line)
  }
  set(paths: Vec[][], lift = 0.07) {
    let k = 0
    for (const line of paths)
      for (let i = 1; i < line.length && k + 2 <= this.capacity; i++)
        for (const v of [line[i - 1], line[i]])
          this.pos.setXYZ(k++, v[0], v[2] + lift, -v[1])
    this.geo.setDrawRange(0, k)
    this.pos.needsUpdate = true
  }
}
const dummy = new T.Object3D()
function setPart(
  mesh: T.InstancedMesh,
  index: number,
  p: T.Vector3,
  s: T.Vector3,
  yaw = 0,
  tilt = 0,
) {
  dummy.position.copy(p)
  dummy.scale.copy(s)
  dummy.rotation.set(0, yaw, tilt, 'YXZ')
  dummy.updateMatrix()
  mesh.setMatrixAt(index, dummy.matrix)
}
function pool(
  parent: T.Group,
  geometry: T.BufferGeometry,
  mat: T.Material,
  max: number,
) {
  const m = new T.InstancedMesh(geometry, mat, max)
  m.instanceMatrix.setUsage(T.DynamicDrawUsage)
  m.frustumCulled = false
  m.castShadow = true
  m.count = 0
  parent.add(m)
  return m
}
const vec = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
function footprint(group: T.Group, color: string) {
  const shape = new T.Shape()
  shape.moveTo(-0.07, -0.1)
  shape.quadraticCurveTo(-0.1, -0.16, 0, -0.16)
  shape.quadraticCurveTo(0.075, -0.16, 0.075, -0.08)
  shape.lineTo(0.063, 0.112)
  shape.quadraticCurveTo(0.03, 0.155, -0.045, 0.128)
  shape.lineTo(-0.07, -0.1)
  const m = new T.Mesh(
    new T.ShapeGeometry(shape),
    new T.MeshBasicMaterial({
      color,
      side: T.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    }),
  )
  const obj = new T.Group()
  m.rotation.x = -Math.PI / 2
  obj.add(m)
  group.add(obj)
  return obj
}
function makeTag(parent: HTMLElement) {
  const el = document.createElement('span')
  el.className = 'world-tag'
  parent.appendChild(el)
  return el
}
export class Overlays {
  private lines: Record<string, LinePool>
  private people: Pedestrians
  private cloudGeo = new T.BufferGeometry()
  private cloudAttr = new T.Float32BufferAttribute(
    new Float32Array(12000 * 3),
    3,
  )
  private mapGeo = new T.BufferGeometry()
  private mapAttr = new T.Float32BufferAttribute(new Float32Array(400 * 3), 3)
  private feet: T.Group[]
  private staticFrame?: Frame
  private globalFlow: RouteFlow
  private localFlow: RouteFlow
  private motionPreference = window.matchMedia(
    '(prefers-reduced-motion: reduce)',
  )
  private fixtures: T.Group
  private tags: HTMLSpanElement[] = []
  private com: T.Mesh
  private boxPool: T.InstancedMesh
  private risk: T.Mesh
  constructor(
    private groups: Record<Layer, T.Group>,
    private data: City,
    private tagLayer: HTMLElement,
    surface: GroundSurface,
    portraits: PortraitSet,
  ) {
    this.people = new Pedestrians(groups.people, data.dem, surface, portraits)
    this.globalFlow = new RouteFlow(groups.global, false)
    this.localFlow = new RouteFlow(groups.local, true)
    this.lines = {
      candidates: new LinePool(groups.local, '#8ca6a0', 3200, 0.48),
      history: new LinePool(groups.global, '#bb7558'),
      forecast: new LinePool(groups.semantic, '#717171'),
      memory: new LinePool(groups.semantic, '#757575', 2000, 0.65),
      feet: new LinePool(groups.footholds, '#8a8a8a', 800),
      grid: new LinePool(groups.footholds, '#8d8d8d', 650, 0.65),
    }
    this.cloudGeo.setAttribute('position', this.cloudAttr)
    this.cloudGeo.setDrawRange(0, 0)
    const points = new T.Points(
      this.cloudGeo,
      new T.PointsMaterial({
        color: '#6f6f6f',
        size: 0.05,
        opacity: 0.86,
        transparent: true,
      }),
    )
    points.frustumCulled = false
    groups.cloud.add(points)
    this.mapGeo.setAttribute('position', this.mapAttr)
    this.mapGeo.setDrawRange(0, 0)
    const spatial = new T.Points(
      this.mapGeo,
      new T.PointsMaterial({
        color: '#828282',
        size: 0.042,
        opacity: 0.7,
        transparent: true,
      }),
    )
    spatial.frustumCulled = false
    groups.semantic.add(spatial)
    this.feet = [
      footprint(groups.footholds, '#818181'),
      footprint(groups.footholds, '#808080'),
    ]
    this.fixtures = new T.Group()
    groups.obstacles.add(this.fixtures)
    const b = new T.BoxGeometry(1, 1, 1)
    this.boxPool = pool(
      groups.semantic,
      b,
      new T.MeshBasicMaterial({
        color: '#9a9a9a',
        transparent: true,
        opacity: 0.09,
        depthWrite: false,
      }),
      120,
    )
    this.risk = new T.Mesh(
      new T.RingGeometry(0.55, 0.63, 44),
      new T.MeshBasicMaterial({
        color: '#6f6f6f',
        side: T.DoubleSide,
        transparent: true,
        opacity: 0.85,
      }),
    )
    this.risk.rotation.x = -Math.PI / 2
    groups.local.add(this.risk)
    this.com = new T.Mesh(
      new T.SphereGeometry(0.052, 10, 8),
      new T.MeshBasicMaterial({ color: '#878787', depthTest: false }),
    )
    groups.footholds.add(this.com)
    this.com.renderOrder = 9
  }
  private buildStatic(f: Frame) {
    this.globalFlow.setPath(
      routeSurface(
        f.navigation.globalRoute,
        this.data,
        f.fixtures,
        f.scene === 'city',
      ),
    )
    disposeGraph(this.fixtures)
    this.fixtures.clear()
    const mesh = courseFixtures(f.fixtures)
    if (mesh) this.fixtures.add(mesh)
    this.staticFrame = f
  }
  set(f: Frame) {
    const last = this.staticFrame,
      path = f.navigation.globalRoute,
      fixtures = f.fixtures
    if (
      !last ||
      last.scene !== f.scene ||
      path.length !== last.navigation.globalRoute.length ||
      path.some((p, i) =>
        p.some((x, k) => x !== last.navigation.globalRoute[i][k]),
      ) ||
      fixtures.length !== last.fixtures.length ||
      fixtures.some((o, i) => {
        const prev = last.fixtures[i]
        return (
          o.kind !== prev.kind ||
          o.width !== prev.width ||
          o.height !== prev.height ||
          o.yaw !== prev.yaw ||
          o.length !== prev.length ||
          o.station !== prev.station ||
          o.position.some((x, k) => x !== prev.position[k])
        )
      })
    )
      this.buildStatic(f)
    this.lines.candidates.set(
      f.navigation.localCandidates
        .filter((c) => c.id !== f.navigation.selected)
        .map((c) => c.path),
      0.012,
    )
    this.localFlow.setPath(
      f.navigation.selectedTrajectory,
      f.navigation.station,
    )
    this.lines.history.set([f.navigation.history], 0.009)
    const persons = f.perception.pedestrians
    const outlines: Vec[][] = []
    for (const o of persons) {
      const [e, n, z] = o.position
      for (const h of [0.07, 1.74])
        outlines.push(
          [
            [-0.27, -0.25],
            [0.27, -0.25],
            [0.27, 0.25],
            [-0.27, 0.25],
            [-0.27, -0.25],
          ].map(([x, y]) => [e + x, n + y, z + h]),
        )
      for (const x of [-0.27, 0.27])
        for (const y of [-0.25, 0.25])
          outlines.push([
            [e + x, n + y, z + 0.07],
            [e + x, n + y, z + 1.74],
          ])
    }
    this.lines.forecast.set(
      [...outlines, ...persons.map((o) => [o.position, ...o.prediction])],
      0.1,
    )
    this.lines.memory.set(
      f.perception.semanticMap.objects
        .filter((o) => o.moving)
        .map((o) => o.history),
    )
    const people = f.perception.pedestrians
    this.boxPool.count = people.length
    people.forEach((o, i) =>
      setPart(this.boxPool, i, point(o.position, 0.85), vec(0.54, 1.7, 0.5)),
    )
    this.boxPool.instanceMatrix.needsUpdate = true
    const cloud = f.perception.pointCloud
    cloud.forEach((p, i) => this.cloudAttr.setXYZ(i, p[0], p[2] + 0.09, -p[1]))
    this.cloudAttr.needsUpdate = true
    this.cloudGeo.setDrawRange(0, cloud.length)
    const map = f.perception.semanticMap.points || []
    map
      .slice(0, 400)
      .forEach((p, i) => this.mapAttr.setXYZ(i, p[0], p[2] + 0.085, -p[1]))
    this.mapAttr.needsUpdate = true
    this.mapGeo.setDrawRange(0, Math.min(400, map.length))
    f.terrain.predictedFootholds.forEach((h, i) => {
      this.feet[i].position.copy(point(h.position, 0.13))
      this.feet[i].rotation.y = f.robot.rotation[2] + Math.PI / 2
    })
    this.lines.feet.set(Object.values(f.terrain.footTrails), 0.12)
    const grid = f.terrain.elevationMap,
      rows: Vec[][] = []
    for (let i = 0; i < grid.length; i += 5) rows.push(grid.slice(i, i + 5))
    for (let patch = 0; patch < grid.length; patch += 15)
      for (let i = 0; i < 5; i++)
        rows.push(grid.slice(patch, patch + 15).filter((_, j) => j % 5 === i))
    this.lines.grid.set(rows, 0.1)
    this.risk.visible = !!f.safety.riskZones.length
    if (this.risk.visible)
      this.risk.position.copy(point(f.safety.riskZones[0], 0.145))
    this.com.position.copy(point(f.robot.com))
  }
  animate(
    a: Frame,
    b: Frame,
    u: number,
    camera: T.Camera,
    width: number,
    height: number,
    metersPerPixel: number,
    sensingPeople: boolean,
  ) {
    const time =
      b.status === 'paused' || b.status === 'complete'
        ? b.timestamp
        : T.MathUtils.lerp(a.timestamp, b.timestamp, u)
    this.globalFlow.animate(time, metersPerPixel, this.motionPreference.matches)
    this.localFlow.animate(time, metersPerPixel, this.motionPreference.matches)
    if (sensingPeople || this.groups.people.visible) this.people.update(a, b, u, camera.position)
    const items = [
      {
        id: modelName(b.robot.model),
        p: point(b.robot.position, b.robot.baseHeight + 0.56),
      },
      ...(b.errand &&
      (b.errand.phase === 'outbound' || b.errand.phase === 'collecting')
        ? [
            {
              id: b.errand.kind === 'parcel' ? '取件 · 快递柜' : '买菜 · 菜摊',
              p: point(b.errand.pickup, 1.03),
            },
          ]
        : []),
      ...(this.groups.semantic.visible
        ? b.perception.semanticMap.objects
            .filter((x) => x.state === 'observed')
            .slice(0, 8)
            .map((x) => ({
              id: x.name || x.id,
              p: point(x.position, x.kind === 'pedestrian' ? 1.85 : 0.55),
            }))
        : []),
    ]
    for (let i = 0; i < Math.max(this.tags.length, items.length); i++) {
      const tag = this.tags[i] || (this.tags[i] = makeTag(this.tagLayer)),
        item = items[i]
      if (!item) {
        tag.hidden = true
        continue
      }
      const p = item.p.project(camera)
      tag.hidden =
        p.z < 0 || p.z > 1 || Math.abs(p.x) > 0.94 || Math.abs(p.y) > 0.91
      if (!tag.hidden) {
        tag.textContent = item.id
        tag.classList.toggle('robot-tag', i === 0)
        tag.style.transform =
          'translate(' +
          ((p.x + 1) * width) / 2 +
          'px,' +
          ((1 - p.y) * height) / 2 +
          'px) translate(-50%,-100%)'
      }
    }
  }
  dispose() {
    this.tags.forEach((t) => t.remove())
  }
}
