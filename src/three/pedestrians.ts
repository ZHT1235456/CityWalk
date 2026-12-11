import * as T from 'three'
import type { Frame, Grid } from '../types'
import { ground, point } from './geometry'
import type { GroundSurface } from './groundSurface'
import {
  garment,
  handModel,
  clothLimb,
  enableClothBending,
  jacketMaterial,
  type Outfit,
} from './personModels'
import { faceProfile, type FaceProfile, type PortraitSet } from './portraits'
import { dogBody, dogHead, dogTail } from './dogGeometry'
import {
  coloredModel,
  ellipsoid,
  profile,
  rod,
  softBox,
  type ModelPiece,
} from './modelGeometry'

const up = new T.Vector3(0, 1, 0)
const plain = () =>
  new T.MeshStandardMaterial({ color: 'white', roughness: 0.86 })
const colored = () =>
  new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.77 })
const palettes = [
  ['#708f88', '#39494a', '#bc8b6d', '#5b473e'],
  ['#c08765', '#4d535e', '#cf9e80', '#f1e8d8'],
  ['#8d7c95', '#394d48', '#e0b496', '#dfd8c9'],
  ['#879462', '#4a4f5b', '#be9174', '#564f46'],
  ['#648498', '#635951', '#dfad88', '#c6b9a2'],
  ['#ae7268', '#404c57', '#cea183', '#ddd6c9'],
]
export class Pedestrians {
  private meshes: T.InstancedMesh[] = []
  private heads = new Map<FaceProfile, T.InstancedMesh[]>()
  private nearFaces = new Set<string>()
  private coats: T.InstancedMesh[]
  private hips: T.InstancedMesh
  private pants: T.InstancedMesh
  private sleeves: T.InstancedMesh
  private arms: T.InstancedMesh
  private hands: T.InstancedMesh[]
  private longSleeves: T.InstancedMesh
  private shoe: T.InstancedMesh
  private glasses: T.InstancedMesh
  private pack: T.InstancedMesh
  private shadow: T.InstancedMesh
  private dogBody: T.InstancedMesh
  private dogHead: T.InstancedMesh
  private dogTail: T.InstancedMesh
  private dogLimbs: T.InstancedMesh
  private paws: T.InstancedMesh
  private leads: T.InstancedMesh
  private pose = new T.Object3D()
  private tint = new T.Color()
  constructor(
    group: T.Group,
    private grid: Grid,
    private surface: Pick<GroundSurface, 'height'>,
    portraits: PortraitSet,
  ) {
    const batch = (
      g: T.BufferGeometry,
      mat: T.Material,
      count = 120,
      cast = true,
    ) => {
      const mesh = new T.InstancedMesh(g, mat, count)
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
      // Both cameras may draw before the first actor frame. Allocate the
      // colour attribute before WebGL creates either camera's vertex bindings.
      mesh.setColorAt(0, new T.Color('white'))
      mesh.instanceColor!.setUsage(T.DynamicDrawUsage)
      mesh.userData.tints = new Array<string>(count)
      mesh.frustumCulled = false
      mesh.castShadow = cast
      mesh.receiveShadow = cast
      mesh.count = 0
      group.add(mesh)
      this.meshes.push(mesh)
      return mesh
    }
    for (const [profile, levels] of portraits) {
      const heads = levels.map((source, detail) => {
        const head = batch(
          source.geometry,
          source.material as T.MeshStandardMaterial,
        )
        head.name = `Pedestrian face ${profile} ${detail ? 'far' : 'near'}`
        head.userData.walkerFace = profile
        head.userData.braided = profile.startsWith('plait')
        head.userData.detail = detail
        return head
      })
      this.heads.set(profile, heads)
    }
    this.dogBody = batch(dogBody(), colored(), 16)
    this.dogBody.name = 'Walking dogs'
    this.dogHead = batch(dogHead(), colored(), 16)
    this.dogTail = batch(dogTail(), colored(), 16)
    this.dogLimbs = batch(new T.CylinderGeometry(0.83, 1, 1, 9), plain(), 128)
    this.paws = batch(ellipsoid(0.046, 0.028, 0.031, 10), plain(), 64)
    this.leads = batch(new T.CylinderGeometry(1, 1, 1, 8), plain(), 128, false)
    this.leads.name = 'Held dog leads'
    const styles: Outfit[] = ['shirt', 'jacket', 'cardigan']
    this.coats = [false, true].flatMap((fitted) =>
      styles.map((style) => batch(garment(style, fitted), jacketMaterial())),
    )
    this.hips = batch(
      profile(
        [
          [0, 0.1, 0.132, 0],
          [0.1, 0.146, 0.174, -0.012],
          [0.192, 0.118, 0.151, 0],
        ],
        16,
      ),
      plain(),
    )
    this.pants = batch(clothLimb('trousers'), colored(), 240)
    this.longSleeves = batch(clothLimb('sleeve'), colored(), 240)
    enableClothBending(this.pants)
    enableClothBending(this.longSleeves)
    this.sleeves = batch(
      profile(
        [
          [-0.5, 0.75, 0.8, 0],
          [-0.46, 0.85, 0.9, 0],
          [0.1, 0.93, 1, 0],
          [0.39, 1, 1.02, 0],
          [0.5, 0.58, 0.66, 0],
        ],
        12,
      ),
      plain(),
      240,
    )
    this.arms = batch(
      profile(
        [
          [-0.5, 0.56, 0.64, 0],
          [-0.18, 0.7, 0.82, 0],
          [0.23, 0.92, 1, 0],
          [0.5, 0.84, 0.86, 0],
        ],
        12,
      ),
      plain(),
      240,
    )
    this.hands = [
      batch(handModel(-1, false), colored()),
      batch(handModel(1, false), colored()),
      batch(handModel(1, true), colored(), 16),
    ]
    this.hands.forEach(
      (mesh, i) =>
        (mesh.name = [
          'Left relaxed hands',
          'Right relaxed hands',
          'Leash grips',
        ][i]),
    )
    this.shoe = batch(
      coloredModel([
        [softBox(0.262, 0.043, 0.106, 0.018), '#f1eadd', [0.032, 0.022, 0]],
        [ellipsoid(0.122, 0.053, 0.053), '#b5b4ae', [0.034, 0.064, 0]],
        [ellipsoid(0.063, 0.055, 0.052), '#c6c2b8', [-0.021, 0.084, 0]],
        [softBox(0.054, 0.008, 0.055, 0.003), '#f2efe3', [0.059, 0.11, 0]],
      ]),
      colored(),
      240,
    )
    const wire = (points: T.Vector3[], radius: number) =>
      new T.TubeGeometry(new T.CatmullRomCurve3(points), 18, radius, 6)
    const frames: ModelPiece[] = [
      [
        wire(
          [
            new T.Vector3(0.105, 0.018, -0.011),
            new T.Vector3(0.116, 0.022, 0),
            new T.Vector3(0.105, 0.018, 0.011),
          ],
          0.00165,
        ),
        '#655d51',
      ],
    ]
    for (const side of [-1, 1]) {
      const temple = [
        [0.105, 0.018, 0.065],
        [0.087, 0.019, 0.071],
        [0.045, 0.021, 0.082],
        [0.013, 0.024, 0.089],
        [-0.012, 0.029, 0.094],
        [-0.031, 0.018, 0.1],
        [-0.042, -0.002, 0.092],
      ].map(([x, y, z]) => new T.Vector3(x, y, side * z))
      frames.push(
        [
          new T.TorusGeometry(0.0238, 0.0018, 6, 32)
            .rotateY(Math.PI / 2)
            .scale(1, 0.76, 1.16),
          '#655d51',
          [0.105, 0.016, side * 0.038],
        ],
        [wire(temple, 0.00165), '#655d51'],
      )
    }
    this.glasses = batch(coloredModel(frames), colored(), 16)
    this.pack = batch(
      coloredModel([
        [softBox(0.133, 0.305, 0.218, 0.044), '#4b5952', [-0.156, 0.31, 0]],
        [softBox(0.065, 0.146, 0.183, 0.023), '#606a59', [-0.216, 0.242, 0]],
        ...[-1, 1].map(
          (s) =>
            [
              rod([0.058, 0.506, s * 0.134], [0.096, 0.245, s * 0.1], 0.014),
              '#52615a',
            ] as ModelPiece,
        ),
      ]),
      colored(),
    )
    const c = document.createElement('canvas')
    c.width = c.height = 48
    const ctx = c.getContext('2d')!,
      shade = ctx.createRadialGradient(24, 24, 0, 24, 24, 24)
    shade.addColorStop(0, 'rgba(30,37,31,.36)')
    shade.addColorStop(0.5, 'rgba(30,36,30,.18)')
    shade.addColorStop(1, 'rgba(30,36,30,0)')
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, 48, 48)
    this.shadow = batch(
      new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new T.MeshBasicMaterial({
        map: new T.CanvasTexture(c),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
      120,
      false,
    )
  }
  update(a: Frame, b: Frame, u: number, camera: T.Vector3) {
    const nextNearFaces = new Set<string>()
    const robotEye = point(b.robot.position, b.robot.baseHeight + 0.54)
    for (const mesh of this.meshes) mesh.count = 0
    const obj = this.pose,
      one = new T.Vector3(1, 1, 1),
      axis = new T.Vector3()
    const tint = (mesh: T.InstancedMesh, i: number, color: string) => {
      if (mesh.userData.tints[i] === color) return
      mesh.userData.tints[i] = color
      mesh.setColorAt(i, this.tint.set(color))
      mesh.instanceColor!.needsUpdate = true
    }
    const place = (
      mesh: T.InstancedMesh,
      p: T.Vector3,
      scale: T.Vector3,
      yaw: number,
      color?: string,
      pitch = 0,
    ) => {
      obj.position.copy(p)
      obj.rotation.set(0, yaw, pitch, 'YXZ')
      obj.scale.copy(scale)
      obj.updateMatrix()
      const i = mesh.count++
      mesh.setMatrixAt(i, obj.matrix)
      if (color) tint(mesh, i, color)
    }
    const limb = (
      mesh: T.InstancedMesh,
      top: T.Vector3,
      bottom: T.Vector3,
      r: number,
      color: string,
    ) => {
      axis.subVectors(top, bottom)
      const length = axis.length()
      obj.position.copy(top).lerp(bottom, 0.5)
      obj.quaternion.setFromUnitVectors(up, axis.normalize())
      obj.scale.set(r, length * 1.05, r)
      obj.updateMatrix()
      const i = mesh.count++
      mesh.setMatrixAt(i, obj.matrix)
      tint(mesh, i, color)
    }
    const actors = (b.perception.actors ?? b.perception.pedestrians).slice(
      0,
      120,
    )
    const previous = new Map(
      (a.perception.actors ?? a.perception.pedestrians).map((o) => [o.id, o]),
    )
    const dogs = actors.filter((o) => o.kind === 'dog')
    const companions = new Map(dogs.map((o) => [o.owner, o]))
    const grips = new Map<string, T.Vector3>()
    for (const person of actors) {
      if (person.kind === 'dog' || person.kind === 'leash') continue
      const prev = previous.get(person.id),
        pos = point(person.position)
      if (prev) pos.lerpVectors(point(prev.position), pos, u)
      const earth = ground(this.grid, pos.x, -pos.z)
      const onGround =
        person.role !== 'shopper' && Math.abs(pos.y - earth) < 0.115
      if (onGround && person.phase === undefined)
        pos.y = this.surface.height(pos.x, -pos.z)
      const id = Number(person.id.match(/\d+$/)?.[0]) || 0,
        senior = person.role === 'senior',
        variant = id + (person.id.startsWith('C-') ? 3 : 0),
        braided = !senior && [1, 3].includes(variant % 5),
        style = senior ? 2 : variant % 4 < 2 ? 0 : 1,
        colors = senior
          ? ['#a79b85', '#485454', '#c6a185', '#695a4e']
          : palettes[variant % palettes.length]
      const size = senior
        ? 0.927
        : (braided ? 0.942 : 0.956) + ((id * 7) % 11) * 0.008
      const heading =
        person.yaw ?? Math.atan2(person.velocity[1], person.velocity[0])
      const yaw =
          prev?.yaw === undefined
            ? heading
            : prev.yaw +
              u *
                Math.atan2(
                  Math.sin(heading - prev.yaw),
                  Math.cos(heading - prev.yaw),
                ),
        cs = Math.cos(yaw),
        sn = Math.sin(yaw)
      const speed = Math.hypot(person.velocity[0], person.velocity[1])
      const phase =
        person.phase === undefined
          ? ((pos.x * cs - pos.z * sn) * 2 * Math.PI) / 1.18 + id * 2
          : T.MathUtils.lerp(prev?.phase ?? person.phase, person.phase, u)
      const swing = Math.sin(phase),
        power = Math.min(1, speed / 0.64),
        bob = 0.019 * power * Math.cos(phase * 2)
      const w = (x: number, y: number, z: number) =>
        new T.Vector3(
          pos.x + size * (cs * x + sn * z),
          pos.y + y * size,
          pos.z + size * (-sn * x + cs * z),
        )
      // The renderer bends the whole sleeve or trouser leg through the joint.
      // Store both joint vectors in the walker's local axes for main, head and shadow passes.
      const cloth = (
        mesh: T.InstancedMesh,
        end: T.Vector3,
        joint: T.Vector3,
        root: T.Vector3,
        color: string,
      ) => {
        const index = mesh.count
        place(mesh, root, one, yaw, color)
        const local = (name: string, target: T.Vector3) => {
          axis.subVectors(target, root).multiplyScalar(1 / size)
          const a = mesh.geometry.getAttribute(
            name,
          ) as T.InstancedBufferAttribute
          a.setXYZ(
            index,
            cs * axis.x - sn * axis.z,
            axis.y,
            sn * axis.x + cs * axis.z,
          )
        }
        local('clothJoint', joint)
        local('clothEnd', end)
      }
      one.setScalar(size)
      place(this.shadow, w(0, 0.026, 0), new T.Vector3(0.8, 1, 0.52), yaw)
      place(this.hips, w(0, 0.757 + bob, 0), one, yaw, colors[1])
      place(
        this.coats[Number(braided) * 3 + style],
        w(0, 0.883 + bob, 0),
        one,
        yaw,
        colors[0],
      )
      if (!senior && !braided && id % 3 === 1)
        place(this.pack, w(0, 0.883 + bob, 0), one, yaw)
      const lean = senior ? 0.032 : 0
      const head = w(0.012 + lean, 1.611 + bob, 0)
      if (senior) place(this.glasses, head, one, yaw)
      const distance = Math.min(
        head.distanceToSquared(camera),
        head.distanceToSquared(robotEye),
      )
      const near =
        distance < (this.nearFaces.has(person.id) ? 19 ** 2 : 16 ** 2)
      if (near) nextNearFaces.add(person.id)
      const heads = this.heads.get(faceProfile(variant, senior, braided))!
      place(heads[near ? 0 : 1], head, one, yaw, colors[2])
      const dog = companions.get(person.id)
      // Keep one hand on the lead through a turn. The dog's normal lane is
      // on the park side of the same short stretch as its handler.
      const handSide = 1
      for (const side of [-1, 1]) {
        const stride = side * swing * power,
          lift = Math.max(0, side * Math.cos(phase)) * power
        const hip = w(0, 0.856 + bob, side * 0.092),
          knee = w(0.034 + stride * 0.15, 0.455 + 0.052 * lift, side * 0.095)
        const footX = stride * (senior ? 0.169 : 0.232),
          sole = 0.008 + (senior ? 0.072 : 0.11) * lift
        const shoe = w(footX, sole, side * 0.104)
        if (onGround)
          shoe.y =
            pos.y + ground(this.grid, shoe.x, -shoe.z) - earth + sole * size
        const ankle = shoe.clone()
        ankle.y += 0.092 * size
        cloth(this.pants, hip, knee, ankle, colors[1])
        place(this.shoe, shoe, one, yaw, colors[3])
        const shoulder = w(0, 1.366 + bob, side * (braided ? 0.158 : 0.174)),
          elbow = w(
            -0.037 - stride * 0.097,
            1.14 + bob,
            side * (braided ? 0.187 : 0.204),
          )
        const holding = dog && side === handSide
        const wrist = holding
          ? w(0.23, 1.045 + bob, side * 0.235)
          : w(0.04 - stride * 0.174, 0.966 + bob + 0.025 * lift, side * 0.216)
        const covered = style !== 0 || variant % 3 !== 0
        if (covered) cloth(this.longSleeves, shoulder, elbow, wrist, colors[0])
        else {
          limb(this.sleeves, shoulder, elbow, 0.07 * size, colors[0])
          limb(this.arms, elbow, wrist, 0.048 * size, colors[2])
        }
        const pitch = holding ? 0.73 : 0.12 - stride * 0.23
        place(
          this.hands[holding ? 2 : side > 0 ? 1 : 0],
          wrist,
          one,
          yaw,
          colors[2],
          pitch,
        )
        if (holding)
          grips.set(
            person.id,
            new T.Vector3(0.012, -0.076, -0.03).applyMatrix4(obj.matrix),
          )
      }
    }
    for (const dog of dogs) {
      const prev = previous.get(dog.id)
      const pos = point(dog.position)
      if (prev) pos.lerpVectors(point(prev.position), pos, u)
      const heading = dog.yaw ?? 0,
        last = prev?.yaw ?? heading
      const yaw =
        last +
        u * Math.atan2(Math.sin(heading - last), Math.cos(heading - last))
      const phase = T.MathUtils.lerp(prev?.phase ?? 0, dog.phase ?? 0, u)
      const power = Math.min(1, Math.hypot(...dog.velocity.slice(0, 2)) / 0.62)
      const bob = 0.011 * power * Math.cos(phase * 2),
        cs = Math.cos(yaw),
        sn = Math.sin(yaw)
      const w = (x: number, y: number, z: number) =>
        new T.Vector3(
          pos.x + x * cs + z * sn,
          pos.y + y,
          pos.z - x * sn + z * cs,
        )
      one.setScalar(1)
      place(this.dogBody, w(0, bob, 0), one, yaw)
      place(
        this.dogHead,
        w(0, bob + 0.006 * Math.sin(phase) * power, 0),
        one,
        yaw,
      )
      place(this.dogTail, w(0, bob, 0.018 * Math.sin(phase)), one, yaw)
      place(this.shadow, w(0, 0.011, 0), new T.Vector3(0.61, 1, 0.27), yaw)
      for (const front of [-1, 1])
        for (const side of [-1, 1]) {
          const swing = front * side * Math.sin(phase) * power,
            lift = Math.max(0, front * side * Math.cos(phase)) * power
          const x = front * 0.176 - 0.021,
            z = side * 0.074
          const joint = w(x, 0.26 + bob, z),
            knee = w(
              x + (front > 0 ? -0.036 : 0.045) + swing * 0.033,
              0.145 + lift * 0.022,
              z,
            )
          const paw = w(x + swing * 0.096, 0.026 + lift * 0.045, z)
          paw.y +=
            ground(this.grid, paw.x, -paw.z) - ground(this.grid, pos.x, -pos.z)
          limb(this.dogLimbs, joint, knee, 0.034, '#ae8054')
          limb(this.dogLimbs, knee, paw, 0.024, '#e2c9a3')
          place(this.paws, paw, one, yaw, '#d9c5a8')
        }
      const grip = grips.get(dog.owner ?? '')
      if (grip) {
        const clip = w(-0.043, 0.454 + bob, 0)
        let start = grip
        for (let j = 1; j <= 8; j++) {
          const t = j / 8,
            end = grip.clone().lerp(clip, t)
          end.y -= 0.115 * 4 * t * (1 - t)
          limb(this.leads, start, end, 0.012, '#98563f')
          start = end
        }
      }
    }
    this.nearFaces = nextNearFaces
    for (const mesh of [this.pants, this.longSleeves]) {
      mesh.geometry.attributes.clothJoint.needsUpdate = true
      mesh.geometry.attributes.clothEnd.needsUpdate = true
    }
    for (const mesh of this.meshes) {
      mesh.instanceMatrix.needsUpdate = true
    }
  }
}
