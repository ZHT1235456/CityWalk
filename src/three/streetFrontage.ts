import * as T from 'three'
import { shopIcon } from './architecturalPaint'
import type { Area, Circuit, SolidRow, Vec } from '../types'
import { coloredModel, ellipsoid, type ModelPiece } from './modelGeometry'

type Frontage = NonNullable<Circuit['frontage']>
type Piece = (
  g: T.BufferGeometry,
  color: string,
  x: number,
  y: number,
  z: number,
) => void
type Box = (
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  color: string,
) => void

const finishes: Record<string, [string, string, string]> = {
  produce: ['#315747', '#e9d49b', '#bbb096'],
  bakery: ['#724937', '#ffe0a4', '#b48965'],
  florist: ['#315c52', '#eddfbe', '#849681'],
  books: ['#804f40', '#f6e3bd', '#a79579'],
  lobby: ['#374b50', '#dfc690', '#92938c'],
  tailor: ['#485561', '#e6d1ac', '#a4a8a0'],
  barber: ['#58473f', '#e9d9bc', '#978779'],
  cafe: ['#403d39', '#f0c998', '#a4876a'],
  pharmacy: ['#48645c', '#eef1de', '#b4bfad'],
}

// Casework and merchandise stay behind the shop windows. Each business has
// a different display as well as a different door and sign.
function windowDisplay(
  use: string,
  x: number,
  floor: number,
  span: number,
  box: Box,
  part: Piece,
) {
  const back = -1.4
  const slab = (
    a: number,
    h: number,
    z: number,
    w: number,
    high: number,
    d: number,
    color: string,
  ) => box(x + a, floor + h, z, w, high, d, color)
  const shape = (
    g: T.BufferGeometry,
    color: string,
    a: number,
    h: number,
    z: number,
  ) => part(g, color, x + a, floor + h, z)
  if (use === 'lobby') {
    for (const pos of [-1, 1])
      slab(pos * span * 0.28, 1.36, -2.78, 0.62, 0.91, 0.085, '#b5ad96')
    slab(0, 0.45, -2.15, span * 0.62, 0.1, 0.54, '#8e7258')
    return
  }
  if (use === 'florist') {
    for (let i = 0; i < 10; i++) {
      const a = (((i % 5) - 2) * span) / 5.8,
        row = Math.floor(i / 5)
      const z = -0.64 - row * 0.86,
        pot = 0.17 + 0.03 * (i % 3),
        h = 0.33 + 0.15 * (i % 4)
      shape(
        new T.CylinderGeometry(pot, pot * 0.71, pot * 1.9, 12),
        i % 3 ? '#ac7756' : '#ddd0ae',
        a,
        pot,
        z,
      )
      shape(
        new T.CylinderGeometry(0.026, 0.034, h, 7),
        '#5b6651',
        a,
        pot * 1.8 + h / 2,
        z,
      )
      for (let j = 0; j < 5; j++) {
        const t = j * 2.4 + i,
          g = ellipsoid(0.115, 0.21, 0.092, 9).rotateZ(0.52).rotateY(t)
        shape(
          g,
          j % 2 ? '#47633e' : '#809259',
          a + 0.12 * Math.cos(t),
          pot * 1.6 + h,
          z + 0.12 * Math.sin(t),
        )
        if (i % 3)
          shape(
            ellipsoid(0.065, 0.068, 0.06, 8),
            i % 2 ? '#c7846f' : '#ddbd73',
            a + 0.12 * Math.cos(t),
            pot * 1.6 + h + 0.15,
            z + 0.12 * Math.sin(t),
          )
      }
    }
    return
  }
  if (use === 'barber') {
    for (const a of [-span * 0.24, span * 0.24]) {
      slab(a, 1.55, -2.65, 1.04, 1.45, 0.13, '#735f48')
      slab(a, 1.55, -2.55, 0.88, 1.28, 0.035, '#a5b8ad')
      shape(
        new T.CylinderGeometry(0.26, 0.36, 0.1, 16),
        '#6d7067',
        a,
        0.07,
        back,
      )
      shape(
        new T.CylinderGeometry(0.072, 0.08, 0.47, 12),
        '#85877b',
        a,
        0.32,
        back,
      )
      slab(a, 0.56, back, 0.61, 0.14, 0.58, '#6d5649')
      slab(a, 0.83, back + 0.22, 0.61, 0.48, 0.14, '#6d5649')
    }
    return
  }
  if (use === 'cafe') {
    for (const a of [-span * 0.27, span * 0.22]) {
      shape(
        new T.CylinderGeometry(0.46, 0.46, 0.07, 20),
        '#9b734d',
        a,
        0.78,
        back,
      )
      shape(
        new T.CylinderGeometry(0.08, 0.25, 0.72, 12),
        '#514e43',
        a,
        0.38,
        back,
      )
      for (const side of [-1, 1]) {
        shape(
          new T.CylinderGeometry(0.24, 0.24, 0.08, 14),
          '#ac8359',
          a + side * 0.69,
          0.47,
          back,
        )
        slab(a + side * 0.69, 0.23, back, 0.075, 0.45, 0.075, '#575a50')
      }
      shape(
        new T.CylinderGeometry(0.066, 0.051, 0.14, 10),
        '#e0d6b8',
        a + 0.12,
        0.88,
        back,
      )
    }
    return
  }
  if (use === 'tailor') {
    slab(0, 0.8, back, span * 0.85, 0.12, 0.91, '#93704b')
    for (let k = 0; k < 7; k++)
      shape(
        new T.CylinderGeometry(0.12, 0.12, 0.84, 14).rotateX(Math.PI / 2),
        ['#526b71', '#b39781', '#787560'][k % 3],
        ((k - 3) * span) / 8.7,
        1.03,
        back,
      )
    slab(0, 1.82, -2.45, span * 0.8, 0.09, 0.42, '#917753')
    return
  }
  const stock = ['#ae705d', '#6e8674', '#c4ad71', '#617584', '#d3b6a1']
  const levels = use === 'books' || use === 'pharmacy' ? 4 : 2
  for (const x of [-span * 0.39, span * 0.39]) {
    for (const z of [-0.78, -1.56])
      slab(x, 0.5, z, 0.069, 1.0, 0.069, '#6d6250')
  }
  for (let row = 0; row < levels; row++) {
    const h = 0.53 + row * 0.43,
      z = -1.0 - (levels === 2 ? row * 0.37 : 0)
    slab(0, h, z, span * 0.9, 0.075, 0.68, '#977453')
    slab(0, h - 0.04, z + 0.31, span * 0.9, 0.13, 0.042, '#78604b')
    if (use === 'produce' || use === 'bakery') {
      for (const side of [-1, 0, 1])
        slab(
          side * span * 0.28,
          h + 0.058,
          z + 0.22,
          span * 0.26,
          0.096,
          0.028,
          use === 'produce' ? '#977851' : '#79624c',
        )
    }
    for (let k = 0; k < 9; k++) {
      const a = ((k - 4) * span) / 10.7
      if (use === 'produce' || use === 'bakery') {
        for (let j = 0; j < 2; j++)
          shape(
            use === 'bakery'
              ? ellipsoid(0.17, 0.088, 0.11, 10).rotateY(0.27 * k)
              : ellipsoid(0.1, 0.1, 0.09, 9),
            use === 'bakery'
              ? k % 2
                ? '#c88c4d'
                : '#d7ab6b'
              : ['#9c4836', '#798a45', '#d4a244'][Math.floor(k / 3)],
            a,
            h + 0.13,
            z + (j - 0.5) * 0.23,
          )
      } else {
        const w = use === 'books' ? 0.12 : 0.29,
          height = 0.2 + 0.048 * ((k + row) % 4)
        for (let j = 0; j < (use === 'books' ? 3 : 1); j++)
          slab(
            a + j * 0.13,
            h + 0.04 + height / 2,
            z,
            w,
            height,
            0.22,
            stock[(k + 2 * row + j) % stock.length],
          )
      }
    }
  }
}

export function streetFrontage(
  f: Frontage,
  building: Area,
  solids: SolidRow[],
  glassMaterial: T.MeshStandardMaterial,
  shellMaterial: T.MeshStandardMaterial,
  roof: number,
  nightfall: T.IUniform<number>,
) {
  const a = building.ring[(f.edge + 1) % building.ring.length],
    b = building.ring[f.edge]
  const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]),
    cs = Math.cos(yaw),
    sn = Math.sin(yaw)
  const group = new T.Group(),
    parts: ModelPiece[] = [],
    glass: ModelPiece[] = []
  group.name = 'Street-level shopfronts'
  group.position.set(a[0], 0, -a[1])
  group.rotation.y = yaw
  const part: Piece = (geo, color, x, y, z) =>
    parts.push([geo, color, [x, y, z]])
  const box: Box = (x, y, z, w, h, d, color) =>
    part(new T.BoxGeometry(w, h, d), color, x, y, z)
  const pane = (x: number, y: number, z: number, w: number, h: number) =>
    glass.push([new T.PlaneGeometry(w, h), '#b5d0c9', [x, y, z]])
  const solid = (
    id: string,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) =>
    solids.push([
      'shop-' + id,
      'structure',
      a[0] + cs * x + sn * z,
      a[1] + sn * x - cs * z,
      y,
      w,
      d,
      h,
      yaw,
    ])

  const atlas = document.createElement('canvas')
  atlas.width = 1024
  atlas.height = 1024
  const ctx = atlas.getContext('2d')!
  const signs: { geo: T.PlaneGeometry; at: Vec }[] = []
  let start = 0
  for (const [i, bay] of f.bays.entries()) {
    const { width: w, floor: y, use } = bay,
      middle = start + w / 2
    const [trim, letter, flag] = finishes[use],
      lobby = use === 'lobby'
    const door = start + w * bay.door,
      doorWidth = lobby ? 3.48 : 1.48,
      doorTop = lobby ? 3.46 : 2.36
    const left = door - doorWidth / 2,
      right = door + doorWidth / 2,
      end = start + w
    const h = f.lintel - y,
      back = -3.1,
      signY = y + (lobby ? 3.76 : 3.07)
    box(middle, y - 0.7, -1.57, w, 1.4, 3.16, '#aca393')
    box(middle, y + h / 2, back, w, h, 0.18, flag)
    box(middle, y + 0.111, back + 0.11, w - 0.27, 0.222, 0.065, trim)
    if (!lobby) {
      box(middle, y + 2.52, -2.91, w - 0.4, 0.105, 0.19, '#796f61')
      for (const u of [-0.28, 0.28]) {
        box(middle + w * u, y + 2.46, -2.83, 0.46, 0.061, 0.18, '#dad4bd')
        box(middle + w * u, y + 2.423, -2.81, 0.38, 0.026, 0.135, '#fff0bf')
      }
    }
    box(middle, f.lintel - 0.1, -1.48, w, 0.2, 3.15, '#d7cbb8')
    box(start + 0.13, y + h / 2, -1.52, 0.26, h, 3.12, '#bbb2a0')
    solid(i + '-back', middle, y - 1, back, w, h + 1, 0.18)
    solid(i + '-pier', start + 0.13, y - 1, -1.51, 0.26, h + 1, 3.12)
    if (i === f.bays.length - 1)
      box(end - 0.12, y + h / 2, -1.51, 0.24, h, 3.12, '#c5bba8')
    // A continuous lintel and stone pilasters join all the tenant fit-outs.
    box(middle, f.lintel - 0.18, 0.045, w, 0.36, 0.38, '#c9c1af')
    box(start + 0.17, y + h / 2, 0.08, 0.3, h, 0.32, '#d2c8b4')
    for (const [lo, hi] of [
      [start + 0.3, left - 0.1],
      [right + 0.1, end - 0.15],
    ]) {
      const width = hi - lo,
        x = (lo + hi) / 2
      if (width < 0.28) continue
      const sill = lobby ? 0.1 : use === 'books' ? 0.67 : 0.35
      box(x, y + sill / 2, -0.065, width, sill, 0.2, flag)
      pane(x, y + (sill + 2.6) / 2, -0.095, width, 2.6 - sill)
      box(x, y + sill + 0.022, 0.005, width, 0.065, 0.15, trim)
      box(x, y + 2.6, 0.005, width, 0.085, 0.15, trim)
      const n = Math.ceil(width / (lobby ? 2.1 : 1.82))
      for (let j = 0; j <= n; j++)
        box(
          lo + (width * j) / n,
          y + (2.6 + sill) / 2,
          -0.015,
          0.067,
          2.6 - sill,
          0.16,
          trim,
        )
      solid(
        i + '-window-' + (lo < door ? 'l' : 'r'),
        x,
        y - 1,
        -0.065,
        width,
        3.64,
        0.2,
      )
    }
    // Door leaves recess into the mapped building. Its mid-block lobby aligns
    // with the pedestrian approach across the sidewalk.
    const recess = lobby ? 0.91 : 0.52
    for (const side of [-1, 1]) {
      box(
        door + side * (doorWidth / 2 + 0.02),
        y + doorTop / 2,
        -recess / 2,
        0.12,
        doorTop,
        recess + 0.2,
        lobby ? '#bcab90' : trim,
      )
      const leaf = door + side * doorWidth * 0.25,
        leafWidth = doorWidth * 0.5 - 0.04
      pane(leaf, y + doorTop * 0.5, -recess, leafWidth - 0.07, doorTop - 0.12)
      for (const edge of [-1, 1])
        box(
          leaf + edge * (leafWidth * 0.5 - 0.019),
          y + doorTop * 0.5,
          -recess + 0.012,
          0.038,
          doorTop,
          0.064,
          trim,
        )
      box(leaf, y + 0.115, -recess + 0.015, leafWidth, 0.23, 0.07, trim)
      box(
        leaf,
        y + doorTop - 0.032,
        -recess + 0.015,
        leafWidth,
        0.064,
        0.07,
        trim,
      )
      box(leaf, y + 1.06, -recess + 0.013, leafWidth - 0.05, 0.046, 0.061, trim)
      box(
        door + side * 0.12,
        y + 1.09,
        -recess + 0.11,
        0.033,
        0.42,
        0.046,
        '#d5c49f',
      )
    }
    box(
      door,
      y + doorTop + 0.047,
      -recess / 2,
      doorWidth + 0.16,
      0.094,
      recess + 0.2,
      trim,
    )
    solid(i + '-door', door, y - 1, -recess, doorWidth, doorTop + 1, 0.1)
    const fascia = lobby ? 4.02 : 3.43
    box(
      middle,
      y + (2.64 + fascia) / 2,
      -0.1,
      w - 0.32,
      fascia - 2.64,
      0.29,
      lobby ? '#4d5c5c' : flag,
    )
    const upper = f.lintel - 0.37 - y
    if (upper > fascia + 0.07) {
      const midHeight = y + (fascia + upper) / 2
      pane(middle, midHeight, -0.17, w - 0.32, upper - fascia)
      box(middle, y + fascia + 0.032, -0.07, w - 0.32, 0.064, 0.19, trim)
      box(middle, f.lintel - 0.385, -0.075, w - 0.32, 0.053, 0.2, '#7c827b')
      // Transom blinds sit behind the glass, in the depth of the lintel.
      for (let k = 0; k < 3; k++) {
        const blindY = f.lintel - 0.52 - k * 0.145
        if (blindY > y + fascia + 0.08)
          part(
            new T.BoxGeometry(w - 0.48, 0.051, 0.14).rotateX(-0.28),
            '#a09e8e',
            middle,
            blindY,
            -0.37,
          )
      }
      for (let j = 1; j < Math.ceil(w / 1.55); j++)
        box(
          start + (w * j) / Math.ceil(w / 1.55),
          y + (fascia + upper) / 2,
          -0.045,
          0.073,
          upper - fascia,
          0.12,
          '#b9b4a5',
        )
    }
    // The masonry head, recessed soffit and vertical fins share the host building.
    // Trim ends at each bay joint, clear of adjacent roof caps and other shop bays.
    box(middle, f.lintel - 0.31, 0.22, w - 0.05, 0.055, 0.38, '#797b72')
    box(middle, f.lintel - 0.16, 0.29, w - 0.045, 0.17, 0.46, '#cec7b6')
    const finHeight = roof - f.lintel - 0.48
    if (finHeight > 0.8) {
      const count = Math.max(1, Math.round(w / 3.4))
      for (let k = 0; k < count; k++) {
        const x = start + (w * (k + 0.5)) / count
        box(
          x,
          f.lintel + finHeight * 0.5,
          0.09,
          0.115,
          finHeight,
          0.45,
          '#bcbcb0',
        )
      }
    }
    if (finHeight > 1.9) {
      const x = middle, apron = Math.min(w-1.1, 7.6)
      box(x, f.lintel+.31, .25, w-.3, .15, .55, '#a59e8b')
      if (i % 3 === 1 || lobby) {
        const sill = f.lintel+.44
        box(x,sill,.55,apron,.14,1.12,'#b2aa97')
        box(x,sill+.84,1.01,apron-.18,.061,.061,'#677572')
        for (let j=0; j<=Math.round(apron/.64); j++)
          box(x-apron/2+.12+(apron-.24)*j/Math.round(apron/.64),sill+.43,1.01,.037,.8,.037,'#727b74')
      } else {
        for (const side of [-1,1]) {
          const edge = x+side*(w*.5-.26)
          box(edge,f.lintel+finHeight*.5,.20,.31,finHeight,.55,'#a19b8b')
        }
        box(x,roof-.47,.36,w-.35,.16,.94, i%2?'#a5a59a':'#8d9b94')
      }
    }
    for (const z of [-1.45, -2.65]) {
      const lampWidth = Math.min(2.2, w * 0.21)
      box(middle, f.lintel - 0.222, z, lampWidth, 0.052, 0.19, '#787872')
      box(
        middle,
        f.lintel - 0.254,
        z,
        lampWidth - 0.06,
        0.015,
        0.142,
        '#fff0c9',
      )
    }
    const displayLeft = bay.door > 0.5,
      displayX = displayLeft
        ? (start + 0.37 + left) / 2
        : (right + end - 0.37) / 2
    const displayWidth = displayLeft ? left - start - 0.38 : end - right - 0.38
    windowDisplay(use, displayX, y, displayWidth, box, part)
    if (lobby) {
      box(door, y + 3.51, 0.61, 5.8, 0.22, 1.48, '#56615b')
      box(door, y + 3.385, 0.65, 5.54, 0.032, 1.21, '#b8a381')
    } else if (['produce', 'bakery', 'florist', 'cafe'].includes(use)) {
      const n = use === 'bakery' ? 13 : 1
      for (let j = 0; j < n; j++) {
        const aw = displayWidth + 0.03,
          u = displayX - aw / 2 + (aw * (j + 0.5)) / n,
          col = n > 1 && j % 2 ? '#d1bc95' : trim
        part(
          new T.BoxGeometry(aw / n, 0.06, 0.94).rotateX(0.16),
          col,
          u,
          y + 2.62,
          0.4,
        )
        box(u, y + 2.47, 0.84, aw / n, 0.18, 0.075, col)
      }
    }
    if (['bakery', 'books', 'florist', 'cafe'].includes(use)) {
      const x = end - 0.77, height = y + 3.26
      box(x, height + 0.49, 0.55, 0.08, 0.08, 1.04, '#51574e')
      for (const dz of [-0.23, 0.23])
        box(x, height + 0.39, 0.83 + dz, 0.043, 0.16, 0.043, '#51574e')
      box(x, height, 0.83, 0.095, 0.72, 0.73, '#535e55')
      const icon = new T.CanvasTexture(shopIcon(use))
      icon.colorSpace = T.SRGBColorSpace
      icon.anisotropy = 4
      const enamel = new T.MeshStandardMaterial({
        map: icon, emissiveMap: icon, emissive: '#ffd6a4', roughness: .57,
      })
      enamel.onBeforeCompile = (shader) => {
        shader.uniforms.nightfall = nightfall
        shader.fragmentShader = 'uniform float nightfall;\n' + shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= .10+.89*nightfall;',
        )
      }
      const face = new T.PlaneGeometry(.68, .68)
      for (const side of [-1, 1]) {
        const panel = new T.Mesh(face, enamel)
        panel.rotation.y = side * Math.PI / 2
        panel.position.set(x + side * .053, height, .83)
        group.add(panel)
      }
    }
    const tileX = (i % 2) * 512,
      tileY = Math.floor(i / 2) * 128
    ctx.fillStyle = trim
    ctx.fillRect(tileX, tileY, 512, 128)
    ctx.fillStyle = letter
    ctx.font =
      use === 'books' || use === 'bakery'
        ? '600 76px "SimSun", serif'
        : '600 70px "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(bay.label, tileX + 256, tileY + 67)
    const geo = new T.PlaneGeometry(
      lobby ? 3.36 : Math.min(displayWidth * 0.83, 3.54),
      lobby ? 0.52 : 0.59,
    )
    const uv = geo.attributes.uv
    for (let j = 0; j < uv.count; j++)
      uv.setXY(
        j,
        (tileX + 2 + 508 * uv.getX(j)) / 1024,
        1 - (tileY + 2 + 124 * (1 - uv.getY(j))) / 1024,
      )
    signs.push({ geo, at: [lobby ? door : displayX, signY, 0.073] })
    start = end
  }
  const shell = new T.Mesh(coloredModel(parts), shellMaterial)
  shell.castShadow = shell.receiveShadow = true
  const glazing = new T.Mesh(coloredModel(glass), glassMaterial)
  const texture = new T.CanvasTexture(atlas)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 8
  const paint = new T.MeshStandardMaterial({ map: texture, roughness: 0.84 })
  const signsGroup = new T.Group()
  signsGroup.name = 'Shop entrances'
  for (const { geo, at } of signs) {
    const mesh = new T.Mesh(geo, paint)
    mesh.position.set(...at)
    signsGroup.add(mesh)
  }
  group.add(shell, glazing, signsGroup)
  return group
}
