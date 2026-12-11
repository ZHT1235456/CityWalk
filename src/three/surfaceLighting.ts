import * as T from 'three'
import type { City, XY } from '../types'
import { roadWidth, walking } from './groundSurface'
import { noise, type Placement } from './geometry'
import type { Planting } from './trees'

function granitePaving() {
  const tile = document.createElement('canvas')
  tile.width = tile.height = 512
  const ctx = tile.getContext('2d')!,
    rand = noise(7902)
  ctx.fillStyle = '#666e70'
  ctx.fillRect(0, 0, 512, 512)
  for (let j = 0; j < 8; j++)
    for (let i = 0; i < 4; i++) {
      const x = i * 128 + (j % 2) * 64,
        y = j * 64,
        tone = Math.floor(135 + rand() * 17)
      for (const start of [x, x - 512]) {
        ctx.fillStyle =
          'rgb(' + tone + ',' + (tone + 3) + ',' + (tone + 4) + ')'
        ctx.fillRect(start + 1, y + 1, 126, 62)
        ctx.fillStyle = 'rgba(220,224,215,.33)'
        ctx.fillRect(start + 1, y + 1, 126, 1)
      }
    }
  const tex = new T.CanvasTexture(tile)
  tex.colorSpace = T.SRGBColorSpace
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.anisotropy = 8
  return tex
}

// Bake spatial coverage once. Red follows paved verges, green marks illumination
// below real lamps, and blue softens ground contact at buildings and tree bases.
export class SurfaceLighting {
  private atlas = document.createElement('canvas')
  private ctx: CanvasRenderingContext2D
  private texture: T.CanvasTexture
  private slabs = granitePaving()
  private bounds: T.Vector4
  constructor(
    data: City,
    private nightfall: T.IUniform<number>,
  ) {
    const [w, s, e, n] = data.bounds
    this.bounds = new T.Vector4(w, s, 1 / (e - w), 1 / (n - s))
    this.atlas.width = this.atlas.height = 2048
    this.ctx = this.atlas.getContext('2d')!
    const c = this.ctx
    c.fillStyle = 'black'
    c.fillRect(0, 0, 2048, 2048)
    c.setTransform(
      2048 / (e - w),
      0,
      0,
      -2048 / (n - s),
      (-w * 2048) / (e - w),
      (n * 2048) / (n - s),
    )
    c.lineCap = c.lineJoin = 'round'
    c.strokeStyle = '#ff0000'
    for (const road of data.roads) {
      this.path(road.p, false)
      c.lineWidth = roadWidth(road) + (walking.has(road.kind) ? 1.7 : 8.4)
      c.stroke()
    }
    this.path(data.circuit.sidewalk ?? data.circuit.path, false)
    c.lineWidth = data.circuit.width + 2.3
    c.stroke()
    c.globalCompositeOperation = 'lighter'
    c.strokeStyle = '#000064'
    c.lineWidth = 3
    c.filter = 'blur(3px)'
    for (const b of data.buildings) {
      if (b.base || b.outline) continue
      for (const ring of [b.ring, ...b.holes]) {
        this.path(ring, true)
        c.stroke()
      }
    }
    c.filter = 'none'
    const front = data.circuit.frontage
    const host = data.buildings.find((b) => b.id === front?.building)
    if (host && front) {
      const a = host.ring[(front.edge + 1) % host.ring.length],
        b = host.ring[front.edge]
      const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]),
        cs = Math.cos(yaw),
        sn = Math.sin(yaw)
      let station = 0
      for (const bay of front.bays) {
        for (const u of [0.28, 0.73]) {
          const x = station + bay.width * u
          this.pool(
            a[0] + cs * x + sn * 0.9,
            a[1] + sn * x - cs * 0.9,
            3.85,
            '#00bd00',
          )
        }
        station += bay.width
      }
    }
    this.texture = new T.CanvasTexture(this.atlas)
    this.texture.anisotropy = 4
  }
  private path(points: XY[], close: boolean) {
    const c = this.ctx
    c.beginPath()
    points.forEach(([x, n], i) => {
      if (i) c.lineTo(x, n)
      else c.moveTo(x, n)
    })
    if (close) c.closePath()
  }
  private pool(x: number, n: number, radius: number, color: string) {
    const ctx = this.ctx
    const fade = ctx.createRadialGradient(x, n, 0, x, n, radius)
    fade.addColorStop(0, color)
    fade.addColorStop(1, 'transparent')
    ctx.fillStyle = fade
    ctx.fillRect(x - radius, n - radius, 2 * radius, 2 * radius)
  }
  lamps(placed: Placement[]) {
    for (const p of placed) {
      const yaw = p.yaw ?? 0
      this.pool(
        p.p[0] + Math.cos(yaw) * 1.5,
        -p.p[2] + Math.sin(yaw) * 1.5,
        5.7,
        '#00cc00',
      )
    }
    this.texture.needsUpdate = true
  }
  trees(placed: Planting[]) {
    for (const p of placed) this.pool(p.p[0], -p.p[2], p.s[0] * 0.41, '#0000cc')
    this.texture.needsUpdate = true
  }
  apply(mat: T.MeshStandardMaterial, terrain = false) {
    const original = mat.onBeforeCompile,
      key = mat.customProgramCacheKey()
    mat.customProgramCacheKey = () =>
      key + (terrain ? '/city-ground' : '/city-road')
    mat.onBeforeCompile = (shader, renderer) => {
      original.call(mat, shader, renderer)
      shader.uniforms.surfaceGuide = { value: this.texture }
      shader.uniforms.streetSlabs = { value: this.slabs }
      shader.uniforms.surfaceBounds = { value: this.bounds }
      shader.uniforms.nightfall = this.nightfall
      shader.vertexShader =
        'varying vec2 streetXY;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nstreetXY=vec2(position.x,-position.z);',
        )
      shader.fragmentShader =
        'varying vec2 streetXY; uniform vec4 surfaceBounds; uniform float nightfall; uniform sampler2D surfaceGuide,streetSlabs;\n' +
        shader.fragmentShader
          .replace(
            '#include <alphamap_fragment>',
            `#include <alphamap_fragment>
          vec3 guide=texture2D(surfaceGuide,(streetXY-surfaceBounds.xy)*surfaceBounds.zw).rgb;
          ${
            terrain
              ? `vec3 slab=texture2D(streetSlabs,streetXY/5.25).rgb;
          float grainLuma=dot(stone,vec3(.2126,.7152,.0722));
          diffuseColor.rgb=mix(diffuseColor.rgb,slab*(.80+.76*grainLuma),guide.r*(1.-.89*turf));`
              : ''
          }
          diffuseColor.rgb*=1.-.35*guide.b;`,
          )
          .replace(
            '#include <emissivemap_fragment>',
            `#include <emissivemap_fragment>
          totalEmissiveRadiance+=sqrt(max(diffuseColor.rgb,vec3(0.)))*guide.g*nightfall*vec3(.38,.23,.10);`,
          )
    }
    return mat
  }
  dispose() {
    this.texture.dispose()
    this.slabs.dispose()
  }
}
