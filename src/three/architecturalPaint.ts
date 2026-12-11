import * as T from 'three'
import { noise } from './geometry'

export function paintedRoom(index: number, lit: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = 160
  canvas.height = 144
  const c = canvas.getContext('2d')!,
    seed = noise(927 + index * 79)
  const colors = lit
    ? [
        ['#ebbd82', '#b18663', '#65544c', '#e5c6a0'],
        ['#deb287', '#a2806d', '#58575d', '#d7c5b0'],
        ['#e9ad68', '#a67550', '#5b514d', '#ebc08c'],
        ['#d9c6a4', '#a49b85', '#515e60', '#dad3b8'],
      ][index % 4]
    : ['#82938f', '#586969', '#344753', '#a3a59a']
  const g = c.createLinearGradient(0, 0, 132, 135)
  g.addColorStop(0, colors[2])
  g.addColorStop(0.52, colors[0])
  g.addColorStop(1, colors[1])
  c.fillStyle = g
  c.fillRect(0, 0, 160, 144)
  function poly(color: string, ...coords: number[]) {
    c.fillStyle = color
    c.beginPath()
    c.moveTo(coords[0], coords[1])
    for (let i = 2; i < coords.length; i += 2)
      c.lineTo(coords[i], coords[i + 1])
    c.closePath()
    c.fill()
  }
  poly(colors[1], 0, 0, 35, 21, 35, 115, 0, 144)
  poly(colors[2], 0, 0, 160, 0, 145, 21, 35, 21)
  poly(colors[1], 0, 144, 35, 115, 145, 115, 160, 144)
  c.fillStyle = colors[1]
  c.fillRect(81, 57, 18, 25)
  c.fillStyle = colors[3]
  c.fillRect(83, 59, 14, 21)
  const edge = index % 2 ? 0 : 112
  for (let i = 0; i < 46; i++) {
    c.fillStyle = colors[3]
    c.globalAlpha = 0.4 + 0.48 * (0.5 + 0.5 * Math.cos(i * 0.74))
    c.fillRect(edge + i, 0, 1, 128 + 4 * Math.sin(i * 0.13))
  }
  c.globalAlpha = 1
  c.fillStyle = colors[2]
  c.fillRect(69, 109, 57, 4)
  c.fillRect(74, 113, 3, 14)
  c.fillRect(118, 113, 3, 14)
  if (index % 4 === 0) {
    c.fillStyle = colors[1]
    c.fillRect(90, 97, 8, 11)
    for (let i = 0; i < 12; i++) {
      const a = seed() * 6.28
      poly(
        colors[2],
        94,
        100,
        94 + Math.sin(a) * 7,
        88 + seed() * 10,
        94 + Math.sin(a) * 11,
        83 + seed() * 12,
      )
    }
    c.fillStyle = colors[2]
    c.fillRect(58, 18, 1, 20)
    poly(lit ? '#ffe7b3' : colors[3], 58, 36, 63, 37, 71, 48, 50, 48)
  } else if (index % 4 === 1) {
    c.fillStyle = colors[2]
    c.fillRect(45, 71, 34, 20)
    c.fillRect(59, 90, 4, 6)
    c.fillRect(36, 97, 66, 4)
    c.fillRect(84, 101, 3, 16)
    c.fillStyle = colors[1]
    c.fillRect(48, 73, 28, 15)
    c.fillStyle = colors[3]
    c.fillRect(55, 24, 38, 3)
  } else if (index % 4 === 2) {
    for (const y of [52, 78, 104]) {
      c.fillStyle = colors[2]
      c.fillRect(54, y, 70, 3)
      for (let j = 0; j < 8; j++) {
        c.fillStyle = colors[(j + index) % 4]
        const h = 7 + seed() * 11
        c.fillRect(59 + j * 7, y - h, 3 + seed() * 2, h)
      }
    }
  } else {
    c.fillStyle = colors[2]
    c.fillRect(43, 96, 47, 18)
    c.fillRect(47, 89, 39, 7)
    c.fillRect(112, 71, 2, 44)
    poly(colors[3], 111, 58, 118, 58, 127, 73, 99, 73)
    c.fillStyle = colors[1]
    c.fillRect(49, 92, 14, 8)
    c.fillRect(67, 92, 15, 8)
  }
  if (index % 3 === 2) {
    c.fillStyle = colors[3]
    for (let y = 7; y < 53; y += 5) c.fillRect(0, y, 160, 2)
  }
  return canvas
}

export function shopIcon(use: string) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const c = canvas.getContext('2d')!
  c.fillStyle =
    use === 'bakery' ? '#92543b' : use === 'books' ? '#545f63' : '#416259'
  c.fillRect(0, 0, 128, 128)
  c.strokeStyle = '#f5d9a2'
  c.lineWidth = 3
  c.strokeRect(7, 7, 114, 114)
  c.lineWidth = 5
  c.lineCap = 'round'
  c.lineJoin = 'round'
  c.beginPath()
  if (use === 'bakery') {
    c.ellipse(64, 68, 36, 18, -0.43, 0, Math.PI * 2)
    c.stroke()
    c.beginPath()
    for (let j = 0; j < 3; j++) {
      c.moveTo(42 + 12 * j, 65 - 6 * j)
      c.quadraticCurveTo(50 + 12 * j, 67 - 6 * j, 50 + 12 * j, 76 - 6 * j)
    }
  } else if (use === 'books') {
    c.moveTo(65, 88)
    c.quadraticCurveTo(46, 76, 29, 79)
    c.lineTo(29, 44)
    c.quadraticCurveTo(51, 39, 65, 54)
    c.quadraticCurveTo(78, 40, 99, 43)
    c.lineTo(99, 78)
    c.quadraticCurveTo(76, 77, 65, 88)
    c.lineTo(65, 54)
  } else if (use === 'florist') {
    c.moveTo(42, 93)
    c.quadraticCurveTo(65, 72, 78, 37)
    c.stroke()
    for (const [lx, ly, a] of [
      [58, 61, -0.6],
      [72, 62, 0.75],
      [74, 44, -0.3],
    ]) {
      c.beginPath()
      c.ellipse(lx, ly, 6, 14, a, 0, 2 * Math.PI)
      c.stroke()
    }
  } else {
    c.moveTo(35, 50)
    c.lineTo(39, 74)
    c.quadraticCurveTo(58, 94, 80, 73)
    c.lineTo(84, 50)
    c.closePath()
    c.moveTo(84, 54)
    c.bezierCurveTo(106, 49, 99, 72, 82, 68)
    c.moveTo(29, 90)
    c.lineTo(92, 90)
  }
  c.stroke()
  return canvas
}

// Average room occupancy together with its colours in the mip chain. Sampling a
// new random light per screen pixel would make distant residential towers sparkle.
export function interiorAtlas() {
  const canvas = document.createElement('canvas')
  const tile = 64,
    count = 8
  canvas.width = canvas.height = count * tile
  const ctx = canvas.getContext('2d')!
  const random = noise(7014)
  const paintings = Array.from({ length: 12 }, (_, i) => paintedRoom(i, true))
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      const x = col * tile,
        y = row * tile
      ctx.fillStyle = '#080d12'
      ctx.fillRect(x, y, tile, tile)
      const strength = random()
      if (strength < 0.48) continue
      ctx.globalAlpha = 0.48 + strength * 0.52
      ctx.drawImage(
        paintings[Math.floor(random() * paintings.length)],
        x,
        y,
        tile,
        tile,
      )
      ctx.globalAlpha = 1
    }
  }
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.wrapS = texture.wrapT = T.RepeatWrapping
  texture.anisotropy = 8
  return texture
}
