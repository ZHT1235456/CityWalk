import { paintedRoom, shopIcon } from '../../src/three/architecturalPaint'
import * as T from 'three'
import { streetFrontage } from '../../src/three/streetFrontage'
import { plantTrees } from '../../src/three/trees'
import { streetscape, streetPlacement } from '../../src/three/streetFurniture'
import { noise } from '../../src/three/geometry'
import type { Circuit, Vec } from '../../src/types'

type Bay = NonNullable<Circuit['frontage']>['bays'][number]
type Triple = [number, number, number]
const cube = new T.BoxGeometry(),
  disk = new T.CylinderGeometry(0.5, 0.5, 1, 32)
const pane = new T.PlaneGeometry()
const white = new T.MeshStandardMaterial({ roughness: 0.79 })
const metal = new T.MeshStandardMaterial({ roughness: 0.48, metalness: 0.32 })
const glow = new T.MeshStandardMaterial({
  color: '#87755b',
  emissive: '#ffc17b',
  emissiveIntensity: 1,
})
const front = -5,
  pavementY = 0.18
const roofRib = new T.CylinderGeometry(0.5, 0.5, 1, 9)
const wheel = new T.TorusGeometry(1, 0.073, 7, 28)

function masonry(roof = false) {
  const mat = new T.MeshStandardMaterial({ roughness: roof ? 0.91 : 0.72 })
  const seed = noise(roof ? 3431 : 9271),
    c = document.createElement('canvas')
  c.width = c.height = 256
  const ctx = c.getContext('2d')!,
    data = ctx.createImageData(256, 256)
  for (let i = 0; i < data.data.length; i += 4) {
    const n =
      116 +
      Math.round(
        36 * seed() +
          13 *
            Math.sin(((i / 4) % 256) * 0.049) *
            Math.cos(((i / 1024) | 0) * 0.075),
      )
    data.data.set([n, n, n, 255], i)
  }
  ctx.putImageData(data, 0, 0)
  const texture = new T.CanvasTexture(c)
  texture.wrapS = texture.wrapT = T.RepeatWrapping
  texture.anisotropy = 6
  mat.onBeforeCompile = (s) => {
    s.uniforms.finishGrain = { value: texture }
    s.vertexShader =
      'varying vec3 finishP; varying vec3 faceN;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
      vec4 pFinish=vec4(transformed,1.);vec3 nFinish=normal;
      #ifdef USE_INSTANCING
        pFinish=instanceMatrix*pFinish;nFinish=mat3(instanceMatrix)*nFinish;
      #endif
      finishP=(modelMatrix*pFinish).xyz;faceN=normalize(mat3(modelMatrix)*nFinish);`,
      )
    s.fragmentShader =
      'varying vec3 finishP; varying vec3 faceN; uniform sampler2D finishGrain;\n' +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
      vec3 axis=abs(faceN);vec2 plane=axis.y>.70?finishP.xz:(axis.x>axis.z?finishP.zy:finishP.xy);
      vec2 tile=plane/vec2(${roof ? '2.13,3.25' : '.56,.275'});
      vec2 aa=max(fwidth(tile),vec2(.001));vec2 edge=min(fract(tile),1.-fract(tile));
      vec2 joint=(1.-smoothstep(vec2(0.),aa+.007,edge))*clamp(.021/aa,0.,1.);
      float grain=texture2D(finishGrain,plane/2.65).r-.51;
      diffuseColor.rgb*=1.+grain*${roof ? '.47' : '.23'}-max(joint.x,joint.y)*${roof ? '.35' : '.16'};
    `,
      )
  }
  mat.customProgramCacheKey = () => (roof ? 'tar-roof' : 'ceramic-facade')
  return mat
}

class Pieces {
  private batches = new Map<
    T.Material,
    Map<T.BufferGeometry, { m: T.Matrix4; c: T.Color }[]>
  >()
  private pose = new T.Object3D()
  add(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: string,
    mat: T.Material = white,
    geo: T.BufferGeometry = cube,
    rotation: Triple = [0, 0, 0],
  ) {
    if (!this.batches.has(mat)) this.batches.set(mat, new Map())
    const batch = this.batches.get(mat)!
    if (!batch.has(geo)) batch.set(geo, [])
    this.pose.position.set(x, y, z)
    this.pose.scale.set(w, h, d)
    this.pose.rotation.set(...rotation)
    this.pose.updateMatrix()
    batch.get(geo)!.push({ m: this.pose.matrix.clone(), c: new T.Color(color) })
  }
  finish(group: T.Group) {
    for (const [mat, batch] of this.batches)
      for (const [geo, items] of batch) {
        const mesh = new T.InstancedMesh(geo, mat, items.length)
        items.forEach(({ m, c }, i) => {
          mesh.setMatrixAt(i, m)
          mesh.setColorAt(i, c)
        })
        mesh.castShadow = mesh.receiveShadow = true
        group.add(mesh)
      }
  }
}

// The upper rooms have a recessed reveal and a second layer for the sash and sill.
// Their small interior maps include walls, fabric and objects behind the glass.
function room(index: number, lit: boolean) {
  const canvas = paintedRoom(index, lit)
  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = 4
  return new T.MeshStandardMaterial({
    map: tex,
    emissiveMap: tex,
    emissive: lit ? '#ffd59e' : '#919cad',
    emissiveIntensity: lit ? 1.55 : 0.09,
    roughness: 0.36,
    metalness: 0.12,
  })
}

function groundTextures() {
  const loader = new T.TextureLoader(),
    maps = new Map<string, T.Texture>()
  return (name: string) => {
    if (maps.has(name)) return maps.get(name)!
    const t = loader.load('/assets/' + name + '.webp')
    t.wrapS = t.wrapT = T.RepeatWrapping
    t.anisotropy = 8
    if (!name.endsWith('normal')) t.colorSpace = T.SRGBColorSpace
    maps.set(name, t)
    return t
  }
}

function tiledPlane(w: number, d: number, tile: number) {
  const geometry = new T.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
    uv = geometry.attributes.uv
  for (let i = 0; i < uv.count; i++)
    uv.setXY(i, (uv.getX(i) * w) / tile, (uv.getY(i) * d) / tile)
  return geometry
}

function surface(
  group: T.Group,
  texture: ReturnType<typeof groundTextures>,
  kind: string,
  z: number,
  w: number,
  d: number,
  height: number,
  tile: number,
  color: string,
) {
  const mat = new T.MeshStandardMaterial({
    color,
    map: texture(kind + '-color'),
    normalMap: texture(kind + '-normal'),
    normalScale: new T.Vector2(0.41, 0.41),
    roughness: 0.83,
  })
  if (kind === 'stone')
    mat.onBeforeCompile = (s) => {
      s.fragmentShader = s.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
      float stoneLuma=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
      diffuseColor.rgb=mix(vec3(stoneLuma)*vec3(.94,.96,1.01),diffuseColor.rgb,.44);`,
      )
    }
  const mesh = new T.Mesh(tiledPlane(w, d, tile), mat)
  mesh.position.set(0, height, z)
  mesh.receiveShadow = true
  group.add(mesh)
  return mesh
}

function poolTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const ctx = c.getContext('2d')!,
    g = ctx.createRadialGradient(64, 64, 0, 64, 64, 63)
  g.addColorStop(0, 'rgba(255,180,91,.64)')
  g.addColorStop(0.4, 'rgba(236,146,68,.32)')
  g.addColorStop(1, 'rgba(219,127,63,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 128, 128)
  const t = new T.CanvasTexture(c)
  t.colorSpace = T.SRGBColorSpace
  return t
}

function roofEquipment(
  b: Pieces,
  x: number,
  z: number,
  y: number,
  width: number,
  i: number,
) {
  // Drainage parapets, raised roof access, AC fan guards and tilted collectors.
  const w = Math.min(width * 0.31, 3.5)
  b.add(x - width * 0.23, y + 0.67, z - 2.2, w, 1.34, 2.25, '#b1ac9a')
  b.add(x - width * 0.23, y + 1.39, z - 2.2, w + 0.18, 0.13, 2.44, '#dad0b7')
  b.add(
    x - width * 0.23 + 0.15,
    y + 0.51,
    z - 0.995,
    0.75,
    1.02,
    0.07,
    '#5f6a67',
  )
  for (const side of [-1, 1]) {
    const vx = x + width * 0.19 + side * 0.83,
      vz = z - 2.25
    b.add(vx, y + 0.29, vz, 1.46, 0.55, 1.08, '#b8b8a6', metal)
    b.add(vx, y + 0.588, vz, 0.83, 0.044, 0.83, '#434e50', metal, disk)
    for (let n = -3; n <= 3; n++)
      b.add(
        vx,
        y + 0.62,
        vz + n * 0.092,
        0.73 - Math.abs(n) * 0.085,
        0.027,
        0.024,
        '#939c95',
        metal,
      )
    b.add(vx, y + 0.64, vz, 0.058, 0.027, 0.71, '#aab0a5', metal)
  }
  const deckZ = z + 1.1,
    deckW = width * 0.63
  if (i % 3 !== 0) {
    b.add(
      x,
      y + 0.54,
      deckZ,
      deckW,
      0.105,
      2.7,
      '#394f61',
      metal,
      cube,
      [0.22, 0, 0],
    )
    for (let j = 0; j <= 8; j++)
      b.add(
        x - deckW / 2 + (deckW * j) / 8,
        y + 0.602,
        deckZ,
        0.037,
        0.034,
        2.7,
        '#99a3a0',
        metal,
        cube,
        [0.22, 0, 0],
      )
    for (let j = 0; j < 5; j++) {
      const off = (j - 2) * 0.65
      b.add(
        x,
        y + 0.606 - Math.sin(0.22) * off,
        deckZ + Math.cos(0.22) * off,
        deckW,
        0.032,
        0.033,
        '#929d9d',
        metal,
      )
    }
    for (const s of [-1, 1])
      b.add(
        x + s * deckW * 0.36,
        y + 0.27,
        deckZ - 1,
        0.07,
        0.56,
        0.07,
        '#828a83',
        metal,
      )
  } else {
    b.add(x + 0.5, y + 0.7, deckZ, 1.54, 1.34, 1.54, '#899596', metal, disk)
    for (const h of [0.12, 0.44, 0.79, 1.13, 1.36])
      b.add(x + 0.5, y + h, deckZ, 1.59, 0.065, 1.59, '#b6bcb4', metal, disk)
    b.add(x + 0.5, y + 1.45, deckZ, 0.48, 0.13, 0.48, '#697274', metal, disk)
  }
}

function tiledRoof(
  b: Pieces,
  group: T.Group,
  x: number,
  z: number,
  base: number,
  w: number,
  d: number,
  green: boolean,
) {
  const half = d * 0.5 + 0.34,
    rise = half * 0.36,
    ridge = base + rise
  const slope = Math.atan2(rise, half),
    length = Math.hypot(rise, half)
  const tile = green
    ? ['#49675f', '#648075', '#526e66']
    : ['#3b5062', '#596b79', '#435968']
  const gable = new T.BufferGeometry()
  gable.setAttribute(
    'position',
    new T.Float32BufferAttribute([0, 0, -half, 0, 0, half, 0, rise, 0], 3),
  )
  gable.computeVertexNormals()
  const finish = new T.MeshStandardMaterial({
    color: '#b4aa95',
    side: T.DoubleSide,
    roughness: 0.83,
  })
  for (const dir of [-1, 1]) {
    const g = new T.Mesh(gable, finish)
    g.position.set(x + dir * (w / 2 - 0.12), base, z)
    g.castShadow = g.receiveShadow = true
    group.add(g)
    const zz = z + dir * half * 0.5,
      rot = dir * slope
    b.add(
      x,
      base + rise * 0.5,
      zz,
      w + 0.52,
      0.16,
      length + 0.12,
      tile[0],
      metal,
      cube,
      [rot, 0, 0],
    )
    const columns = Math.ceil(w / 0.31)
    for (let k = 0; k <= columns; k++) {
      b.add(
        x + (k / columns - 0.5) * (w + 0.45),
        base + rise * 0.5 + 0.093,
        zz,
        0.115,
        length + 0.13,
        0.115,
        tile[(k + columns) % 3],
        metal,
        roofRib,
        [Math.PI / 2 + rot, 0, 0],
      )
    }
    for (let k = 1; k < 8; k++) {
      const t = k / 8
      b.add(
        x,
        ridge - rise * t + 0.092,
        z + dir * half * t,
        w + 0.53,
        0.036,
        0.038,
        tile[1],
        metal,
      )
    }
    b.add(
      x,
      base - 0.038,
      z + dir * half,
      w + 0.59,
      0.17,
      0.2,
      '#656c68',
      metal,
    )
  }
  b.add(x, ridge + 0.13, z, 0.25, w + 0.64, 0.25, tile[1], metal, roofRib, [
    0,
    0,
    Math.PI / 2,
  ])
}

function shopSigns(b: Pieces, group: T.Group, bays: Bay[], start: number) {
  let at = start
  bays.forEach((bay, i) => {
    const cx = at + bay.width - 0.73
    at += bay.width
    if (!['florist', 'bakery', 'books', 'cafe'].includes(bay.use)) return
    const canvas = shopIcon(bay.use)
    const tex = new T.CanvasTexture(canvas)
    tex.colorSpace = T.SRGBColorSpace
    const paint = new T.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: '#ffddae',
      emissiveIntensity: 0.39,
      side: T.DoubleSide,
      roughness: 0.55,
    })
    const side = new T.Mesh(pane, paint)
    side.scale.set(0.81, 0.81, 1)
    side.position.set(cx, 3.35, front + 0.92)
    side.rotation.y = -Math.PI / 2
    group.add(side)
    b.add(cx, 3.9, front + 0.53, 0.065, 0.085, 1.13, '#4c514d', metal)
    for (const off of [-0.26, 0.26])
      b.add(cx, 3.78, front + 0.92 + off, 0.039, 0.23, 0.041, '#525954', metal)
    b.add(cx, 3.35, front + 0.92, 0.08, 0.89, 0.89, '#565e55', metal)
    side.position.x -= 0.045
    const reverse = side.clone()
    reverse.rotation.y = Math.PI / 2
    reverse.position.x += 0.09
    group.add(reverse)
  })
}

// Bicycles are parked inside marked kerbside bays, outside the walking circuit.
function bicycles(b: Pieces) {
  const strut = (a: Triple, c: Triple, r: number, color: string) => {
    const p = new T.Vector3(...a),
      q = new T.Vector3(...c),
      delta = q.clone().sub(p)
    const rot = new T.Euler().setFromQuaternion(
      new T.Quaternion().setFromUnitVectors(
        new T.Vector3(0, 1, 0),
        delta.clone().normalize(),
      ),
    )
    p.lerp(q, 0.5)
    b.add(p.x, p.y, p.z, r, delta.length(), r, color, metal, roofRib, [
      rot.x,
      rot.y,
      rot.z,
    ])
  }
  for (const [origin, z, count] of [
    [-30, 5.98, 3],
    [6.1, 5.98, 2],
    [34, 5.98, 2],
  ]) {
    for (const s of [-1, 1])
      b.add(
        origin,
        0.026,
        z + s * 0.66,
        count * 1.86 + 0.6,
        0.014,
        0.043,
        '#b9a77f',
      )
    for (let i = 0; i < count; i++) {
      const x = origin + (i - (count - 1) * 0.5) * 1.86,
        h = 0.38,
        zz = z + (i % 2) * 0.085
      const color = i % 2 ? '#557d75' : '#c38d41'
      for (const k of [-1, 1]) {
        const wx = x + k * 0.48
        b.add(wx, h, zz, 0.34, 0.34, 0.34, '#3c4340', white, wheel)
        for (let j = 0; j < 6; j++) {
          const a = (j * Math.PI) / 6
          strut(
            [wx + Math.cos(a) * 0.286, h + Math.sin(a) * 0.286, zz],
            [wx - Math.cos(a) * 0.286, h - Math.sin(a) * 0.286, zz],
            0.012,
            '#8c9892',
          )
        }
      }
      const l: Triple = [x - 0.48, h, zz],
        r: Triple = [x + 0.48, h, zz],
        ped: Triple = [x - 0.025, 0.35, zz],
        saddle: Triple = [x - 0.19, 0.8, zz],
        handle: Triple = [x + 0.35, 0.85, zz]
      for (const [a, c] of [
        [l, ped],
        [ped, saddle],
        [saddle, l],
        [saddle, handle],
        [handle, ped],
        [handle, r],
      ])
        strut(a, c, 0.043, color)
      strut(saddle, [x - 0.21, 0.93, zz], 0.038, '#7e8783')
      b.add(x - 0.22, 0.946, zz, 0.23, 0.064, 0.145, '#484b46')
      strut(handle, [x + 0.34, 1.015, zz], 0.041, '#7e8783')
      b.add(x + 0.34, 1.015, zz, 0.067, 0.043, 0.35, '#555c58')
      b.add(x + 0.48, 0.78, zz, 0.29, 0.18, 0.23, '#7b8a80', metal)
    }
  }
}

const houseStyles = [
  ['#c2b094', '#526864', '#cbbfa7'],
  ['#b88066', '#506466', '#dfc1a2'],
  ['#92a49a', '#465f60', '#c3c5b1'],
  ['#c6bb9e', '#5c6054', '#dfc8aa'],
  ['#a1a49a', '#486164', '#c8c4ac'],
  ['#b3977c', '#525d58', '#cbbba0'],
  ['#99a299', '#456361', '#c0c4ab'],
  ['#b1816b', '#515d5d', '#dcc2a2'],
  ['#b5b09a', '#596a63', '#d7c9ad'],
]

function houses(
  b: Pieces,
  group: T.Group,
  bays: Bay[],
  start: number,
  rooms: T.MeshStandardMaterial[],
) {
  let cursor = start
  const seed = noise(18264),
    storeys = [2, 1, 2, 3, 2, 2, 3, 1, 2],
    depth = [8, 9.1, 7.7, 9.5, 10, 8, 8.7, 9.4, 8]
  const ceramic = masonry(),
    roofDeck = masonry(true)
  bays.forEach((bay, i) => {
    const w = bay.width,
      x = cursor + w / 2,
      levels = storeys[i],
      d = depth[i],
      base = 4.52
    const [stone, frame, trim] = houseStyles[i],
      y = base + levels * 2.84,
      z = front - d / 2
    b.add(x, (base + y) / 2, z - 0.24, w - 0.055, y - base, d, stone, ceramic)
    // End and rear walls continue all the way to the ground behind the shop display.
    b.add(x, base / 2, z - 1.66, w - 0.06, base, d - 3.05, stone)
    for (const s of [-1, 1])
      b.add(
        x + s * (w / 2 - 0.095),
        base / 2,
        front - 1.7,
        0.13,
        base,
        3.48,
        trim,
      )
    b.add(x, base - 0.04, front - 0.02, w - 0.025, 0.22, 0.62, trim)
    const baysAcross = Math.max(3, Math.round(w / 2.53)),
      pitch = w / baysAcross
    for (let floor = 0; floor < levels; floor++) {
      const sill = base + floor * 2.84 + 0.64
      b.add(x, sill - 0.54, front - 0.076, w - 0.03, 0.075, 0.35, trim)
      for (let col = 0; col < baysAcross; col++) {
        const cx = cursor + (col + 0.5) * pitch,
          ww = pitch * 0.71,
          h = 1.56,
          wy = sill + h * 0.5
        const window = rooms[Math.floor(seed() * rooms.length)]
        b.add(cx, wy, front - 0.119, ww + 0.2, h + 0.18, 0.296, frame)
        b.add(cx, wy, front + 0.044, ww, h, 1, '#ffffff', window, pane)
        b.add(
          cx + ((i % 3) - 1) * ww * 0.1,
          wy,
          front + 0.088,
          0.062,
          h,
          0.072,
          trim,
          metal,
        )
        b.add(cx, wy + 0.37, front + 0.082, ww, 0.053, 0.079, frame, metal)
        b.add(cx, sill - 0.037, front + 0.1, ww + 0.29, 0.11, 0.41, trim)
        b.add(cx, sill + h + 0.083, front + 0.06, ww + 0.24, 0.1, 0.31, trim)
        if (
          ((i === 2 || i === 5 || i === 7) && floor === 0) ||
          ((i === 0 || i === 4) && floor === 1 && col % 2 === 0)
        ) {
          b.add(cx, sill - 0.13, front + 0.38, ww + 0.4, 0.17, 0.9, trim)
          b.add(
            cx,
            sill + 0.49,
            front + 0.78,
            ww + 0.35,
            0.047,
            0.056,
            frame,
            metal,
          )
          for (let j = 0; j < 7; j++)
            b.add(
              cx + (j / 6 - 0.5) * (ww + 0.26),
              sill + 0.17,
              front + 0.78,
              0.035,
              0.6,
              0.041,
              frame,
              metal,
            )
          if (col % 2 === 0) {
            b.add(
              cx - 0.19,
              sill + 0.09,
              front + 0.48,
              0.6,
              0.22,
              0.23,
              '#935f44',
            )
            for (let j = 0; j < 5; j++)
              b.add(
                cx - 0.43 + j * 0.12,
                sill + 0.25 + (j % 2) * 0.055,
                front + 0.47,
                0.18,
                0.2,
                0.18,
                j % 2 ? '#718754' : '#4b6a4c',
                white,
                disk,
              )
          }
        }
      }
    }
    // Glazed party walls, cast stone coping, a roof deck below the parapet.
    b.add(x, y + 0.02, z - 0.15, w + 0.17, 0.18, d + 0.26, trim)
    b.add(x, y + 0.138, z - 0.17, w - 0.25, 0.09, d - 0.21, '#74807f', roofDeck)
    for (const s of [-1, 1]) {
      b.add(
        x,
        y + 0.27,
        z - 0.16 + s * (d / 2 - 0.04),
        w + 0.12,
        0.34,
        0.16,
        stone,
      )
      b.add(
        x,
        y + 0.461,
        z - 0.16 + s * (d / 2 - 0.04),
        w + 0.21,
        0.08,
        0.23,
        trim,
      )
      b.add(x + s * (w / 2 - 0.055), y + 0.27, z - 0.16, 0.15, 0.34, d, stone)
    }
    for (const s of [-1, 1])
      b.add(
        x + s * (w / 2 - 0.24),
        (base + y) * 0.5,
        front - 0.05,
        0.11,
        y - base,
        0.22,
        trim,
      )
    const pipeX = cursor + w - 0.36
    b.add(
      pipeX,
      y * 0.52,
      front + 0.035,
      0.084,
      y * 0.93,
      0.084,
      '#737a70',
      metal,
      disk,
    )
    for (let h = 0.55; h < y; h += 1.55)
      b.add(
        pipeX,
        h,
        front + 0.035,
        0.111,
        0.057,
        0.111,
        '#aaa99a',
        metal,
        disk,
      )
    const next = storeys[i + 1] || 0,
      prev = storeys[i - 1] || 0
    for (const side of [-1, 1]) {
      const other = side === 1 ? next : prev,
        edge = x + (side * w) / 2
      for (let level = other; level < levels; level++) {
        const yy = base + level * 2.84 + 1.43
        for (let k = 0; k < 3; k++) {
          const zz = front - 1.2 - k * 2.58
          b.add(edge, yy, zz, 0.135, 1.68, 1.37, frame)
          b.add(
            edge + side * 0.079,
            yy,
            zz,
            1.23,
            1.51,
            1,
            '#faf5e9',
            rooms[(i + k * 3 + level) % 12],
            pane,
            [0, (side * Math.PI) / 2, 0],
          )
          b.add(edge + side * 0.081, yy, zz, 0.036, 1.52, 0.051, frame, metal)
          b.add(edge + side * 0.09, yy - 0.89, zz, 0.4, 0.11, 1.58, trim)
        }
      }
    }
    if (i % 3 !== 1)
      for (let level = 0; level < levels; level++) {
        const ax = cursor + w * 0.78,
          ay = base + level * 2.84 + 0.32
        b.add(ax, ay, front + 0.16, 0.86, 0.46, 0.38, '#a4a79b', metal)
        b.add(ax - 0.1, ay, front + 0.365, 0.39, 0.35, 0.02, '#626d6a', metal)
        for (let n = 0; n < 6; n++)
          b.add(
            ax - 0.1,
            ay - 0.133 + n * 0.051,
            front + 0.39,
            0.37,
            0.021,
            0.022,
            '#b0b4a7',
            metal,
          )
      }
    if ([1, 5, 7].includes(i))
      tiledRoof(b, group, x, z, y + 0.48, w, d, i === 5)
    else roofEquipment(b, x, z, y + 0.19, w, i)
    cursor += w
  })
}

export function makeBlock(scene: T.Scene, bays: Bay[]) {
  const group = new T.Group()
  scene.add(group)
  const b = new Pieces(),
    loader = groundTextures(),
    total = bays.reduce((n, v) => n + v.width, 0)
  const start = -total / 2
  const rooms = Array.from({ length: 12 }, (_, i) =>
    room(i, i % 5 !== 1 && i % 5 !== 3),
  )
  const warmth = { value: 1 }
  const shopFinish = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.7,
  })
  shopFinish.onBeforeCompile = (s) => {
    s.uniforms.insideWarmth = warmth
    s.vertexShader =
      'varying vec3 shopPoint;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n shopPoint=position;',
      )
    s.fragmentShader =
      'uniform float insideWarmth; varying vec3 shopPoint;\n' +
      s.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float room=smoothstep(.08,2.1,-shopPoint.z)*smoothstep(.16,.37,shopPoint.y)*(1.-smoothstep(2.9,3.65,shopPoint.y));
        float spill=.68+.32*cos(shopPoint.x*1.71);
        totalEmissiveRadiance+=insideWarmth*room*spill*diffuseColor.rgb*vec3(1.25,.58,.20);`,
      )
  }
  const face = streetFrontage(
    {
      edge: 1,
      building: 'study',
      lintel: 4.52,
      bays: bays.map((v) => ({ ...v, floor: pavementY })),
    },
    {
      id: 'study',
      name: '沿街商铺',
      kind: 'commercial',
      ring: [
        [0, -1],
        [total, 0],
        [0, 0],
      ],
      holes: [],
    },
    [],
    new T.MeshPhysicalMaterial({
      vertexColors: true,
      color: '#b3c4ba',
      roughness: 0.15,
      metalness: 0.05,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    }),
    shopFinish,
    4.75,
  )
  face.position.set(start, 0, front)
  group.add(face)
  houses(b, group, bays, start, rooms)
  shopSigns(b, group, bays, start)
  bicycles(b)
  const ground = new T.Mesh(
    tiledPlane(460, 220, 3.05),
    new T.MeshStandardMaterial({
      color: '#b1ad93',
      map: loader('grass-color'),
      roughness: 1,
    }),
  )
  ground.position.y = -0.14
  ground.receiveShadow = true
  group.add(ground)
  surface(group, loader, 'asphalt', 12, 200, 14, 0.01, 3.1, '#9998a4')
  surface(
    group,
    loader,
    'stone',
    -0.12,
    97.58,
    10.3,
    pavementY,
    2.55,
    '#bcbcc0',
  )
  surface(group, loader, 'stone', 23, 175, 7.2, 0.14, 2.8, '#b6b5aa')
  surface(group, loader, 'asphalt', -20.25, 136, 7.1, 0.012, 3.1, '#9e9ba2')
  for (const s of [-1, 1]) {
    surface(
      group,
      loader,
      'asphalt',
      -12.9,
      8.4,
      37.5,
      0.006,
      3.1,
      '#9e9ba2',
    ).position.x = s * 54.45
    surface(
      group,
      loader,
      'stone',
      -8.25,
      1.47,
      26.55,
      pavementY,
      2.55,
      '#b6b5aa',
    ).position.x = s * 49.53
    surface(
      group,
      loader,
      'stone',
      -7.55,
      4.1,
      25.17,
      pavementY,
      2.55,
      '#b6b5aa',
    ).position.x = s * 60.7
    for (let z = -29; z < 2; z += 4.6)
      b.add(s * 54.45, 0.025, z, 0.09, 0.017, 2.0, '#c3bea6')
    for (let k = 0; k < 6; k++)
      b.add(
        s * 54.45 + (k - 2.5) * 1.17,
        0.027,
        2.8,
        0.49,
        0.014,
        2.35,
        '#c8c4b3',
      )
  }
  for (const side of [5.03, 19.38]) {
    for (let x = -69; x < 69; x += 1.2) {
      if (side === 5.03 && Math.abs(Math.abs(x) - 54.45) < 4.6) continue
      b.add(x, 0.079, side, 1.18, 0.17, 0.23, '#c1c0af')
    }
  }
  for (let x = -70; x <= 70; x += 4.3)
    b.add(x, 0.021, 12.1, 2.17, 0.014, 0.1, '#c9c3a9')
  for (let x = -67; x <= 67; x += 6.5)
    b.add(x, 0.025, 6.13, 4.9, 0.016, 0.085, '#d1ab62')
  for (let z = 6; z < 19; z += 1.0)
    b.add(9.8, 0.031, z, 2.7, 0.017, 0.45, '#ded8c9')
  for (const x of [-36, -10, 25, 43]) {
    b.add(x, 0.029, 5.55, 0.74, 0.027, 0.31, '#424a4c', metal)
    for (let j = 0; j < 10; j++)
      b.add(
        x - 0.32 + j * 0.071,
        0.049,
        5.55,
        0.026,
        0.01,
        0.24,
        '#92918a',
        metal,
      )
    b.add(x - 3, 0.029, 10.5, 0.62, 0.026, 0.62, '#555c5d', metal, disk)
  }
  const trees = [
    [-40, 4.05, 5.35],
    [-19.8, 4.18, 5.1],
    [0.4, 4.02, 5.9],
    [24.3, 4.1, 5.45],
    [43, 4.0, 5.6],
    [-45, 21.5, 5.7],
    [-7, 23.9, 5.75],
    [32, 22.9, 5.6],
    [-37, -18, 7.7],
    [-6, -17.7, 8.15],
    [22, -19, 7.6],
    [42, -18, 8.2],
  ]
  plantTrees(
    group,
    trees.map(([x, z, h], i) => ({
      p: [x, 0.17, z] as Vec,
      s: [h * 0.86, h, h * 0.86] as Vec,
      yaw: i * 1.73,
    })),
  )
  for (const [x, z] of trees.filter((t) => t[1] > 0)) {
    b.add(x, 0.184, z, 1.32, 0.028, 1.32, '#50574c')
    for (const s of [-1, 1]) {
      b.add(x + s * 0.69, 0.199, z, 0.075, 0.055, 1.45, '#a5a497')
      b.add(x, 0.199, z + s * 0.69, 1.43, 0.055, 0.075, '#a5a497')
    }
  }
  const place = (x: number, y: number, z: number, a = 0) =>
    streetPlacement([x, y, z], a)
  const cars = [
    [-33, 7.8, 0],
    [-7.4, 7.8, 0],
    [29, 8.05, 0],
    [41, 16.9, Math.PI],
    [-24, 17.3, Math.PI],
    [-56.88, -12.4, Math.PI / 2],
    [52.2, -6, -Math.PI / 2],
    [3, -18.4, Math.PI],
  ]
  const lamps = [-31, -9.1, 14.7, 37]
  streetscape(
    group,
    cars.map(([x, z, a]) => place(x, 0.04, z, a)),
    lamps.map((x) => place(x, 0.18, 4.48, -Math.PI / 2)),
    [],
    [-33, -16, 20].map((x) => place(x, 0.18, 3.88)),
    [-32.1, 21.48].map((x) => place(x, 0.18, 3.86)),
  )
  const wash = new T.MeshBasicMaterial({
    map: poolTexture(),
    transparent: true,
    opacity: 0.46,
    blending: T.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  })
  let at = start
  const pool = (x: number, z: number, w: number, h: number) => {
    const m = new T.Mesh(pane, wash)
    m.rotation.x = -Math.PI / 2
    m.scale.set(w, h, 1)
    m.position.set(x, pavementY + 0.009, z)
    group.add(m)
  }
  for (const [i, v] of bays.entries()) {
    if (i !== 4) {
      const x = at + v.width * 0.5
      pool(x, front + 0.39, v.width * 0.94, 5.25)
      b.add(
        x,
        2.84,
        front - 0.3,
        Math.min(v.width * 0.62, 6.5),
        0.063,
        0.18,
        '#fff4dc',
        glow,
      )
      b.add(
        x,
        2.69,
        front - 2.88,
        Math.min(v.width * 0.66, 6.2),
        0.19,
        0.055,
        '#ffe2b2',
        glow,
      )
    }
    at += v.width
  }
  for (const x of lamps) {
    pool(x, 3.96, 4, 4.6)
    b.add(x, 6.13, 5.63, 0.2, 0.028, 0.45, '#ffffff', glow)
  }
  // A second terrace and a side lane continue the town behind the near block.
  for (let i = 0; i < 11; i++) {
    const x = -59 + i * 11.6,
      w = 9.7 + (i % 3) * 0.48,
      h = 6 + ((i * 5) % 4) * 2.0,
      z = -31 - (i % 3) * 1.1
    b.add(x, h / 2, z, w, h, 7.6, houseStyles[(i + 2) % 9][0])
    b.add(x, h + 0.09, z, w + 0.27, 0.23, 7.9, '#c2c0ae')
    for (let y = 1.6; y < h - 0.6; y += 2.7)
      for (let col = 0; col < 4; col++) {
        const xx = x + (w * (col - 1.5)) / 4.6
        b.add(
          xx,
          y,
          z + 3.86,
          1.28,
          1.65,
          1,
          '#ededdf',
          rooms[(col + i * 2) % 12],
          pane,
        )
        b.add(xx, y - 0.89, z + 3.89, 1.51, 0.11, 0.29, '#d7cbb0')
      }
    if (i % 3 === 1) tiledRoof(b, group, x, z, h + 0.23, w, 7.7, true)
    else roofEquipment(b, x, z, h + 0.22, w, i)
  }
  // The street-level lens looks past both ends of the shop row into the next blocks.
  // Narrow cross streets separate the near terrace from these original end elevations.
  for (const side of [-1, 1])
    for (let i = 0; i < 6; i++) {
      const x = side * (67 + (i % 2) * 3.1),
        z = -38 + i * 11.1,
        h = 7.4 + ((i * 3 + 1) % 5) * 2.0
      b.add(x, h * 0.5, z, 8.5, h, 9.2, houseStyles[(i + 3) % 9][0])
      b.add(x, h + 0.1, z, 8.84, 0.23, 9.51, '#c4bda9')
      for (let yy = 1.6; yy < h - 1; yy += 2.8)
        for (let k = -1; k <= 1; k++) {
          b.add(
            x - side * 4.31,
            yy,
            z + k * 2.6,
            1.46,
            1.56,
            1,
            '#dae1d4',
            rooms[(i * 2 + k + 4) % 12],
            pane,
            [0, (-side * Math.PI) / 2, 0],
          )
          b.add(
            x - side * 4.36,
            yy - 0.86,
            z + k * 2.6,
            0.3,
            0.13,
            1.67,
            '#bab8a5',
          )
        }
    }
  for (let i = 0; i < 9; i++) {
    const x = -63 + i * 15.1,
      z = 45 + (i % 3) * 2.1,
      h = 6.15 + (i % 4) * 2.4
    b.add(x, h / 2, z, 11.8, h, 9, houseStyles[(i + 4) % 9][0])
    b.add(x, h + 0.1, z, 12.1, 0.25, 9.4, '#c6c4b7')
    for (let yy = 1.65; yy < h - 1; yy += 2.7)
      for (let k = -1; k <= 1; k++)
        b.add(
          x + 3.2 * k,
          yy,
          z - 4.55,
          1.7,
          1.62,
          1,
          '#eee5cf',
          rooms[(i + 2 * k + 5) % 12],
          pane,
          [0, Math.PI, 0],
        )
  }
  b.finish(group)
  const local = new T.PointLight('#ffb66b', 21, 10, 2)
  local.position.set(-24, 2.8, front - 1.4)
  group.add(local)
  return (dusk: number) => {
    rooms.forEach((m, i) => {
      m.emissiveIntensity =
        i % 5 !== 1 && i % 5 !== 3 ? 0.12 + 1.38 * dusk : 0.025 + 0.095 * dusk
    })
    warmth.value = 0.11 + 0.87 * dusk
    wash.opacity = 0.025 + 0.56 * dusk
    glow.emissiveIntensity = 0.03 + 1.65 * dusk
    local.intensity = 3 + 24 * dusk
  }
}
