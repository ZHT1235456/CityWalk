import * as T from 'three'
import type { Fixture, Vec } from '../types'
import { servicePoint } from './errandModels'
import { shopArcade, shopSigns, parkSeat } from './shopArcade'
import { coloredModel, rod, softBox, type ModelPiece } from './modelGeometry'

export function courseFixtures(fixtures: Fixture[]) {
  if (!fixtures.length) return null
  const parts: ModelPiece[] = [],
    rails: Vec[][] = [[], []]
  for (const o of fixtures) {
    const [e, n, z] = o.position,
      h = o.height,
      w = o.width,
      l = o.length
    const pos = (x: number, y: number, side: number): Vec => [
      e + x * Math.cos(o.yaw) + side * Math.sin(o.yaw),
      z + y,
      -n - x * Math.sin(o.yaw) + side * Math.cos(o.yaw),
    ]
    const part = (
      geometry: T.BufferGeometry,
      color: string,
      x = 0,
      y = 0,
      side = 0,
    ) => {
      const p = pos(x, y, side)
      parts.push([geometry.rotateY(o.yaw), color, p])
    }
    if (o.kind === 'arcade') {
      shopArcade(o, part)
    } else if (o.kind === 'rest') {
      parkSeat(part)
    } else if (o.kind === 'locker' || o.kind === 'market') {
      servicePoint(o, part)
    } else if (o.kind === 'bollard') {
      // Turned column, inset reflectors and a rounded cap remain inside its measured envelope.
      const turn = (rings: number[][], color: string) =>
        part(
          new T.LatheGeometry(
            rings.map(([radius, y]) => new T.Vector2(radius * w, y * h)),
            48,
          ),
          color,
        )
      turn(
        [
          [0, 0],
          [0.47, 0],
          [0.5, 0.008],
          [0.5, 0.031],
          [0.48, 0.044],
          [0.451, 0.046],
          [0.447, 0.91],
          [0.445, 0.958],
          [0.415, 0.969],
          [0, 0.969],
        ],
        '#515958',
      )
      turn(
        [
          [0.446, 0.744],
          [0.452, 0.746],
          [0.452, 0.758],
          [0.446, 0.76],
        ],
        '#bac0bc',
      )
      turn(
        [
          [0.446, 0.775],
          [0.452, 0.778],
          [0.452, 0.817],
          [0.446, 0.821],
        ],
        '#d3d6cd',
      )
      turn(
        [
          [0.443, 0.951],
          [0.448, 0.953],
          [0.448, 0.961],
          [0.441, 0.963],
        ],
        '#303837',
      )
      turn(
        [
          [0.426, 0.964],
          [0.445, 0.966],
          [0.446, 0.975],
          [0.424, 0.986],
          [0.36, 0.994],
          [0.2, 0.998],
          [0, 1],
        ],
        '#8e9794',
      )
    } else if (o.kind === 'step') {
      part(softBox(l, h, w, 0.012), '#aaaba1', 0, h / 2)
      for (const offset of o.landing ? [] : [0.045, 0.082])
        part(
          new T.BoxGeometry(0.018, 0.007, w - 0.045),
          '#666f68',
          -l / 2 + offset,
          h + 0.003,
        )
      part(
        new T.BoxGeometry(0.026, 0.015, w - 0.02),
        '#d9cc9e',
        -l / 2 + 0.014,
        h - 0.007,
      )
      for (const [j, side] of [-1, 1].entries()) {
        if (o.rails && !o.rails.includes(-side)) continue
        const lateral = side * (w / 2 + 0.075)
        const posts = o.landing ? Math.ceil(l / 1.45) : 1
        for (let k = 0; k < posts; k++) {
          const x = o.landing ? -l / 2 + ((k + 0.5) * l) / posts : 0
          rails[j].push(pos(x, h + 0.88, lateral))
          if (!o.landing && rails[j].length % 3 !== 1) continue
          const bottom = pos(x, h - 0.02, lateral),
            top = pos(x, h + 0.88, lateral)
          parts.push([rod(bottom, top, 0.027), '#717c78'])
          part(
            new T.CylinderGeometry(0.073, 0.077, 0.027, 10),
            '#8a918b',
            x,
            h + 0.01,
            lateral,
          )
        }
      }
    } else if (o.kind === 'gap' || o.kind === 'lintel') {
      for (const side of [-1, 1]) {
        const lateral = side * (w / 2 + 0.073)
        part(softBox(l, 0.088, 0.183, 0.021), '#4c5859', 0, 0.044, lateral)
        for (const x of [-1, 1]) {
          const post = x * (l / 2 - 0.065)
          part(
            softBox(0.079, h - 0.04, 0.08, 0.012),
            '#78888a',
            post,
            h * 0.5,
            lateral,
          )
          part(
            softBox(0.083, 0.09, 0.084, 0.008),
            '#e6a44f',
            post,
            h * 0.71,
            lateral,
          )
        }
        part(softBox(l, 0.065, 0.088, 0.015), '#485d60', 0, h - 0.035, lateral)
        if (o.kind === 'gap')
          part(
            softBox(l - 0.06, 0.04, 0.05, 0.008),
            '#abb4ad',
            0,
            h * 0.4,
            lateral,
          )
      }
      if (o.kind === 'lintel') {
        part(softBox(l, 0.105, w + 0.23, 0.02), '#677575', 0, h + 0.052)
        for (let k = 0; k < 8; k++)
          part(
            new T.BoxGeometry(0.018, 0.075, ((w + 0.22) / 8) * 0.82),
            k % 2 ? '#dfac55' : '#3c484b',
            -l / 2 - 0.005,
            h + 0.052,
            -(w + 0.22) / 2 + ((k + 0.5) * (w + 0.22)) / 8,
          )
      }
    } else if (o.kind === 'bar') {
      part(softBox(l, h * 0.6, w, 0.019), '#7e827f', 0, h * 0.7)
      for (const side of [-1, 1]) {
        part(
          softBox(l, h * 0.4, 0.22, 0.016),
          '#52605e',
          0,
          h * 0.2,
          side * (w / 2 - 0.12),
        )
        part(
          softBox(l + 0.004, h * 0.52, 0.18, 0.008),
          '#e9ddbb',
          0,
          h * 0.71,
          side * w * 0.25,
        )
      }
    } else {
      part(softBox(l, h * 0.18, w, 0.036), '#a4a69b', 0, h * 0.09)
      part(softBox(l * 0.78, h * 0.81, w * 0.94, 0.052), '#777a76', 0, h * 0.58)
      for (const side of [-1, 1]) {
        part(
          softBox(0.012, 0.095, w * 0.84, 0.005),
          '#f0d99f',
          side * l * 0.391,
          h * 0.68,
        )
        for (let j = 0; j < 3; j++)
          part(
            new T.BoxGeometry(0.013, 0.091, 0.09),
            '#485459',
            side * l * 0.399,
            h * 0.68,
            (j - 1) * w * 0.24,
          )
      }
    }
  }
  for (const line of rails) {
    for (let j = 1; j < line.length; j++) {
      parts.push([rod(line[j - 1], line[j], 0.032, 0.032, 10), '#8f9d99'])
      const a: Vec = [...line[j - 1]],
        b: Vec = [...line[j]]
      a[1] -= 0.34
      b[1] -= 0.34
      parts.push([rod(a, b, 0.019, 0.019, 8), '#84918b'])
    }
  }
  if (!parts.length) return null
  const mesh = new T.Mesh(
    coloredModel(parts),
    new T.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.7,
      metalness: 0.09,
    }),
  )
  mesh.castShadow = mesh.receiveShadow = true
  for (const f of fixtures) if (f.kind === 'arcade') mesh.add(shopSigns(f))
  return mesh
}
