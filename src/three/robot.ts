import * as T from 'three'
import { cargoModel, pickupTray } from './errandModels'
import { loadVisuals } from './walkerShell'
import type { Frame, Vec } from '../types'
import { point } from './geometry'

export const robotCatalog = { walker: { name: '步行机器人' } }
export function modelName(_id: string) {
  return '步行机器人'
}
interface Joint {
  name: string
  type: string
  parent: string
  child: string
  xyz: Vec
  rpy: Vec
  axis: Vec
  limits: [number, number]
}
interface Manifest {
  root: string
  links: string[]
  joints: Joint[]
}
export class RobotRig {
  root = new T.Group()
  headCamera = new T.PerspectiveCamera(64, 16 / 9, 0.045, 4200)
  cargo = new T.Group()
  tray = pickupTray()
  private hands: Partial<Record<'L' | 'R', T.Group>> = {}
  private items = {
    parcel: cargoModel('parcel'),
    groceries: cargoModel('groceries'),
  }
  private grip = new T.Vector3()
  private nextBase = new T.Quaternion()
  private walkEuler = new T.Euler()
  private orientation(
    p: Pick<Frame['robot'], 'rotation' | 'quaternion'>,
    out: T.Quaternion,
  ) {
    if (p.quaternion) {
      const [w, x, y, z] = p.quaternion
      return out.set(x, z, -y, w).normalize()
    }
    return out.setFromEuler(
      this.walkEuler.set(p.rotation[0], p.rotation[2], -p.rotation[1], 'YXZ'),
    )
  }
  private axes: { def: Joint; pivot: T.Group; axis: T.Vector3 }[] = []
  private frame = new T.Group()
  constructor() {
    // URDF uses +X forward, +Z up. The PM01 visor ends at x = 0.0953 m.
    this.headCamera.name = 'Robot head camera'
    this.headCamera.position.set(0.098, 0, 0.119)
    this.headCamera.quaternion.setFromRotationMatrix(
      new T.Matrix4().lookAt(
        new T.Vector3(),
        new T.Vector3(1, 0, -0.12),
        new T.Vector3(0, 0, 1),
      ),
    )
    this.cargo.visible = false
    this.cargo.add(this.items.parcel, this.items.groceries)
    this.frame.rotation.x = -Math.PI / 2
    this.root.add(this.frame)
  }
  async load(
    _model: keyof typeof robotCatalog = 'walker',
    manifestUrl = '/assets/walker.json',
  ) {
    const response = await fetch(manifestUrl)
    if (!response.ok) throw Error('关节描述读取失败')
    const def = (await response.json()) as Manifest
    const links = new Map(def.links.map((name) => [name, new T.Group()]))
    for (const [name, group] of links) group.name = name
    this.root.name = 'Walking robot'
    await loadVisuals(links)
    this.hands = {
      L: links.get('LINK_ELBOW_YAW_L'),
      R: links.get('LINK_ELBOW_YAW_R'),
    }
    for (const j of def.joints) {
      const origin = new T.Group(),
        pivot = links.get(j.child)!
      origin.position.set(...j.xyz)
      origin.rotation.set(...j.rpy, 'ZYX')
      origin.add(pivot)
      links.get(j.parent)!.add(origin)
      if (j.type !== 'fixed')
        this.axes.push({
          def: j,
          pivot,
          axis: new T.Vector3(...j.axis).normalize(),
        })
    }
    links.get('LINK_HEAD_YAW')!.add(this.headCamera)
    this.frame.add(links.get(def.root)!)
  }
  update(a: Frame, b: Frame, u: number) {
    const frameFraction = u
    const mid = b.robot.midPose
    const useMid =
      mid &&
      b.timestamp > a.timestamp &&
      Math.abs(mid.from - a.timestamp) < 0.001
    const last = useMid && u >= 0.5 ? mid : a.robot,
      cur = useMid && u < 0.5 ? mid : b.robot
    if (useMid) u = u < 0.5 ? 2 * u : 2 * u - 1
    this.root.position.lerpVectors(
      point(last.position, last.baseHeight),
      point(cur.position, cur.baseHeight),
      u,
    )
    const angle = (i: number) =>
      last.rotation[i] +
      u *
        Math.atan2(
          Math.sin(cur.rotation[i] - last.rotation[i]),
          Math.cos(cur.rotation[i] - last.rotation[i]),
        )
    if (last.quaternion || cur.quaternion)
      this.orientation(last, this.root.quaternion).slerp(
        this.orientation(cur, this.nextBase),
        u,
      )
    else this.root.rotation.set(angle(0), angle(2), -angle(1), 'YXZ')
    for (const { def, pivot, axis } of this.axes) {
      const angle = T.MathUtils.lerp(
        last.jointStates[def.name] || 0,
        cur.jointStates[def.name] || 0,
        u,
      )
      pivot.quaternion.setFromAxisAngle(
        axis,
        T.MathUtils.clamp(angle, ...def.limits),
      )
    }
    const task = b.errand
    this.cargo.visible = !!task && task.phase !== 'cancelled'
    this.tray.visible = task?.phase === 'collecting'
    if (task && this.cargo.visible) {
      this.items.parcel.visible = task.kind === 'parcel'
      this.items.groceries.visible = task.kind === 'groceries'
      const dockYaw =
        b.fixtures.find((o) => o.id === task.facility)?.yaw ??
        b.robot.rotation[2]
      const progress =
        a.errand?.facility === task.facility
          ? T.MathUtils.lerp(a.errand.handoff, task.handoff, frameFraction)
          : task.handoff
      const extend =
        T.MathUtils.smoothstep(progress, 0.03, 0.42) *
        (1 - T.MathUtils.smoothstep(progress, 0.68, 0.96))
      const back = (1 - extend) * 0.44 * (task.hand === 'L' ? 1 : -1)
      this.tray.rotation.y = dockYaw + (task.hand === 'R' ? Math.PI : 0)
      this.tray.position.copy(point(task.pickup))
      this.tray.position.x -= Math.sin(dockYaw) * back
      this.tray.position.z -= Math.cos(dockYaw) * back
      this.cargo.position.copy(this.tray.position)
      this.cargo.position.y += task.kind === 'groceries' ? 0.22 : 0.128
      const blend = T.MathUtils.smoothstep(progress, 0.42, 0.63)
      if (blend > 0 && this.hands[task.hand]) {
        this.grip.set(0.016, task.hand === 'L' ? -0.014 : 0.014, -0.079)
        this.hands[task.hand]!.localToWorld(this.grip)
        this.cargo.position.lerp(this.grip, blend)
      }
      this.cargo.rotation.y =
        dockYaw +
        blend *
          Math.atan2(
            Math.sin(b.robot.rotation[2] - dockYaw),
            Math.cos(b.robot.rotation[2] - dockYaw),
          )
    }
  }
}
