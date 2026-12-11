import * as T from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
  instances,
  material,
  noise,
  placementTiles,
  type Placement,
} from './geometry'
import { distantCrown, palm, underplanting } from './plantForms'
import type { GroundSurface } from './groundSurface'
export type Planting = Placement & { palm?: boolean; roadside?: boolean }

// Street trees sit in flush cast-iron grates that follow the local grade.
export function treeGrates(group: T.Group, trees: Planting[], surface: GroundSurface) {
  const tile = document.createElement('canvas')
  tile.width = tile.height = 256
  const ctx = tile.getContext('2d')!
  ctx.fillStyle = '#a1a49a'
  ctx.fillRect(0,0,256,256)
  ctx.fillStyle = '#60665d'
  ctx.fillRect(8,8,240,240)
  ctx.strokeStyle = '#92988c'
  ctx.lineWidth = 2
  ctx.strokeRect(12,12,232,232)
  for (let k=0; k<4; k++) {
    ctx.save()
    ctx.translate(128,128)
    ctx.rotate(k*Math.PI/2)
    ctx.strokeStyle = '#363c38'
    ctx.lineWidth = 5
    for (let r=51; r<=111; r+=12) {
      ctx.beginPath()
      ctx.arc(0,0,r,.06,Math.PI/2-.06)
      ctx.stroke()
    }
    ctx.restore()
  }
  ctx.fillStyle = '#4e493d'
  ctx.beginPath()
  ctx.arc(128,128,45,0,2*Math.PI)
  ctx.fill()
  const tex = new T.CanvasTexture(tile)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = 8
  const vertices: number[] = [], uv: number[] = [], indices: number[] = []
  for (const t of trees) {
    if (!t.roadside) continue
    const k = vertices.length/3
    const yaw = t.yaw ?? 0, cs = Math.cos(yaw), sn = Math.sin(yaw)
    for (const [u,v] of [[-1,-1],[1,-1],[-1,1],[1,1]]) {
      const x=t.p[0]+.81*(cs*u-sn*v), n=-t.p[2]+.81*(sn*u+cs*v)
      vertices.push(x,surface.height(x,n)+.015,-n)
      uv.push((u+1)/2,(v+1)/2)
    }
    indices.push(k,k+1,k+2,k+2,k+1,k+3)
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  const mesh = new T.Mesh(geo,new T.MeshStandardMaterial({map:tex,roughness:.75,metalness:.30}))
  mesh.receiveShadow = true
  group.add(mesh)
}

// Leaf cards share one locally generated atlas. The branch silhouette, leaf gaps and
// two-sided shading remain visible at pedestrian eye height.
function twigTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const ctx = c.getContext('2d')!,
    rand = noise(10083)
  function stem(
    x: number,
    y: number,
    len: number,
    theta: number,
    level: number,
  ) {
    const tx = x + len * Math.cos(theta),
      ty = y + len * Math.sin(theta)
    ctx.strokeStyle = level === 0 ? '#666743' : '#717b42'
    ctx.lineWidth = level === 0 ? 3.2 : 1.3
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(tx, ty)
    ctx.stroke()
    for (let j = 1; j <= 6; j++)
      for (const side of [-1, 1]) {
        const t = j / 7,
          px = x + (tx - x) * t,
          py = y + (ty - y) * t,
          angle = theta + side * (0.48 + rand() * 0.46)
        if (level === 0) {
          stem(
            px,
            py,
            len * (0.34 + rand() * 0.11) * (1.12 - 0.45 * t),
            angle,
            1,
          )
          continue
        }
        const length = 12 + rand() * 13,
          width = length * (0.25 + rand() * 0.13)
        ctx.save()
        ctx.translate(px, py)
        ctx.rotate(angle)
        const hue = 77 + rand() * 20,
          l = 25 + rand() * 28
        ctx.fillStyle = 'hsl(' + hue + ', 29%, ' + l + '%)'
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.bezierCurveTo(
          length * 0.3,
          -width,
          length * 0.72,
          -width * 0.7,
          length,
          0,
        )
        ctx.bezierCurveTo(length * 0.6, width * 0.8, length * 0.23, width, 0, 0)
        ctx.fill()
        ctx.strokeStyle = 'rgba(192,189,117,.38)'
        ctx.lineWidth = 0.9
        ctx.beginPath()
        ctx.moveTo(1, 0)
        ctx.lineTo(length * 0.85, 0)
        ctx.stroke()
        ctx.restore()
      }
  }
  for (let j = 0; j < 6; j++)
    stem(
      129 + (rand() - 0.5) * 23,
      217 + (rand() - 0.5) * 14,
      148 + rand() * 48,
      -Math.PI / 2 + (j - 2.5) * 0.23,
      0,
    )
  const t = new T.CanvasTexture(c)
  t.colorSpace = T.SRGBColorSpace
  t.anisotropy = 4
  return t
}
export function plantTrees(group: T.Group, trees: Planting[]) {
  const rand = noise(724),
    wood: T.BufferGeometry[] = [],
    leaves: T.BufferGeometry[] = []
  function branch(a: T.Vector3, b: T.Vector3, r1: number, r2: number) {
    const dir = b.clone().sub(a),
      g = new T.CylinderGeometry(r2, r1, dir.length(), 7)
    g.applyQuaternion(
      new T.Quaternion().setFromUnitVectors(
        new T.Vector3(0, 1, 0),
        dir.normalize(),
      ),
    )
    const mid = a.clone().lerp(b, 0.5)
    g.translate(mid.x, mid.y, mid.z)
    wood.push(g)
  }
  const fork = new T.Vector3(0.018, 0.39, -0.009)
  const trunk = new T.BufferGeometry()
  const vertices: number[] = [],
    texcoords: number[] = [],
    faces: number[] = []
  const sections = [
    [-0.009, 0.035, 0.028],
    [0.002, 0.034, 0.023],
    [0.018, 0.032, 0.015],
    [0.05, 0.029, 0.008],
    [0.1, 0.026, 0.003],
    [0.2, 0.023, 0.0015],
    [0.31, 0.02, 0.0009],
    [0.392, 0.017, 0.0004],
  ]
  const sides = 36
  for (const [j, [height, baseRadius, flare]] of sections.entries()) {
    const t = Math.max(0, height) / 0.392
    const centerX = 0.018 * t + 0.004 * Math.sin(Math.PI * t)
    const centerZ = -0.009 * t + 0.003 * Math.sin(2 * Math.PI * t)
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * 2 * Math.PI
      const rib =
        (0.5 + 0.5 * Math.cos(5 * a + 0.35 * Math.sin(2 * a) + 2.6 * height)) **
        3
      const radius =
        baseRadius * (1 + 0.034 * Math.sin(3 * a + height * 8)) + flare * rib
      vertices.push(
        centerX + radius * Math.cos(a),
        height,
        centerZ + radius * Math.sin(a),
      )
      texcoords.push(i / sides, height)
      if (j + 1 < sections.length) {
        const k = j * sides + i,
          m = j * sides + ((i + 1) % sides)
        faces.push(k, k + sides, m, m, k + sides, m + sides)
      }
    }
  }
  const tip = vertices.length / 3,
    last = (sections.length - 1) * sides
  vertices.push(fork.x, 0.392, fork.z)
  texcoords.push(0.5, 0.392)
  for (let i = 0; i < sides; i++)
    faces.push(tip, last + ((i + 1) % sides), last + i)
  trunk.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  trunk.setAttribute('uv', new T.Float32BufferAttribute(texcoords, 2))
  trunk.setIndex(faces)
  trunk.computeVertexNormals()
  wood.push(trunk)
  for (let j = 0; j < 9; j++) {
    const a = j * 2.399 + rand() * 0.42,
      layer = j % 3,
      r = 0.19 + rand() * 0.14 - 0.034 * layer
    const base = fork.clone().add(new T.Vector3(0, layer * 0.075, 0))
    const end = new T.Vector3(
      Math.cos(a) * r,
      0.62 + layer * 0.095 + rand() * 0.08,
      Math.sin(a) * r,
    )
    branch(fork, base.clone().lerp(end, 0.5), 0.014, 0.008)
    branch(base.clone().lerp(end, 0.5), end, 0.008, 0.003)
    for (let k = 0; k < 9; k++) {
      const az = k * 2.399 + j * 0.93,
        t = 0.065 + rand() * 0.09
      const center = end
        .clone()
        .add(
          new T.Vector3(
            Math.cos(az) * t,
            (rand() - 0.32) * 0.17,
            Math.sin(az) * t,
          ),
        )
      const leaf = new T.PlaneGeometry(
        0.29 + rand() * 0.15,
        0.27 + rand() * 0.2,
        1,
        1,
      )
      leaf.rotateX(-0.29 - rand() * 0.92)
      leaf.rotateY(az)
      leaf.rotateZ((rand() - 0.5) * 0.55)
      leaf.translate(center.x, center.y, center.z)
      leaves.push(leaf)
    }
  }
  const bark = material('#726454')
  bark.onBeforeCompile = (s) => {
    s.vertexShader =
      'varying vec3 barkP;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n barkP=position;',
      )
    s.fragmentShader =
      'varying vec3 barkP;\n' +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n diffuseColor.rgb *= .94+.043*sin(barkP.x*430.+sin(barkP.y*18.)*2.+barkP.z*220.)+.027*cos(barkP.z*710.+barkP.y*24.);',
      )
  }
  const woody = mergeGeometries(wood)!,
    canopy = mergeGeometries(leaves)!
  const mat = new T.MeshStandardMaterial({
    map: twigTexture(),
    color: '#e1e6bc',
    side: T.DoubleSide,
    alphaTest: 0.46,
    roughness: 1,
  })
  // Sample distant stands with simpler crowns; near trees receive full leaf cards.
  const midGeom = distantCrown(false),
    farGeom = distantCrown(true)
  const farMat = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
  })
  const foliageMat = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.91,
    side: T.DoubleSide,
  })
  const nearPalm = palm(true),
    farPalm = palm(false),
    grass = underplanting().scale(0.75, 0.48, 0.75)
  const leafDepth = new T.MeshDepthMaterial({
    depthPacking: T.RGBADepthPacking,
    map: mat.map,
    alphaTest: 0.46,
    side: T.DoubleSide,
  })
  for (const { center, local } of placementTiles(trees, 94)) {
    const lod = new T.LOD()
    lod.position.copy(center)
    group.add(lod)
    const detail = new T.Group(),
      mid = new T.Group(),
      far = new T.Group()
    const broad = local.filter((p) => !p.palm),
      palms = local.filter((p) => p.palm)
    if (broad.length) {
      instances(detail, woody, bark, broad)
      const tinted = broad.map((p, i) => ({
        ...p,
        color: ['#e9ecd2', '#d4e4bf', '#ffefce', '#dfe8ca'][i % 4],
      }))
      const leafMesh = instances(detail, canopy, mat, tinted)
      leafMesh.customDepthMaterial = leafDepth
      instances(mid, midGeom, farMat, broad, false)
      instances(far, farGeom, farMat, broad, false)
      const grassBeds = broad.filter((_, i) => i % 3 === 0)
      if (grassBeds.length)
        instances(detail, grass, foliageMat, grassBeds, false)
    }
    if (palms.length) {
      instances(detail, nearPalm, foliageMat, palms)
      instances(mid, farPalm, foliageMat, palms, false)
      instances(far, farPalm, foliageMat, palms, false)
    }
    lod.addLevel(detail, 0)
    lod.addLevel(mid, 97, 0.12)
    lod.addLevel(far, 220, 0.12)
  }
  for (const g of [...wood, ...leaves]) g.dispose()
}
