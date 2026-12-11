import * as T from 'three'
import {
  coloredModel,
  ellipsoid,
  profile,
  rod,
  type ModelPiece,
} from './modelGeometry'

const coat = '#bb8653',
  cream = '#ebd9b7',
  harness = '#3e615d'

export function dogBody() {
  const pieces: ModelPiece[] = [
    [ellipsoid(0.276, 0.137, 0.108, 20), coat, [-0.052, 0.301, 0]],
    [ellipsoid(0.123, 0.173, 0.113, 18), cream, [0.122, 0.303, 0]],
    [ellipsoid(0.116, 0.134, 0.107, 16), coat, [0.154, 0.356, 0]],
    [ellipsoid(0.13, 0.12, 0.107, 16), coat, [-0.222, 0.285, 0]],
    [
      new T.TorusGeometry(1, 0.09, 8, 32)
        .rotateY(Math.PI / 2)
        .scale(0.064, 0.138, 0.112),
      harness,
      [-0.045, 0.301, 0],
    ],
    [
      new T.TorusGeometry(1, 0.1, 8, 32)
        .rotateY(Math.PI / 2)
        .scale(0.05, 0.139, 0.118)
        .rotateZ(-0.34),
      harness,
      [0.096, 0.321, 0],
    ],
    [rod([-0.059, 0.437, 0], [0.142, 0.449, 0], 0.014, 0.012), harness],
    [new T.TorusGeometry(0.018, 0.004, 6, 12), '#b6b9a5', [-0.043, 0.454, 0]],
  ]
  return coloredModel(pieces)
}

export function dogHead() {
  const parts: ModelPiece[] = [
    [
      profile(
        [
          [0.084, 0.046, 0.052, 0.012],
          [0.115, 0.079, 0.078, 0],
          [0.172, 0.104, 0.095, -0.008],
          [0.223, 0.096, 0.094, -0.006],
          [0.268, 0.071, 0.075, 0.003],
          [0.31, 0.046, 0.059, 0.017],
          [0.353, 0.031, 0.046, 0.02],
          [0.38, 0.022, 0.031, 0.017],
        ],
        20,
      ).rotateZ(-Math.PI / 2),
      coat,
      [0, 0.423, 0],
    ],
    [ellipsoid(0.087, 0.029, 0.051, 16), cream, [0.289, 0.377, 0]],
    [ellipsoid(0.026, 0.019, 0.034, 14), '#39342e', [0.38, 0.412, 0]],
  ]
  for (const side of [-1, 1]) {
    parts.push(
      [
        new T.ConeGeometry(0.052, 0.116, 4).scale(0.88, 1, 0.82).rotateZ(0.17),
        coat,
        [0.162, 0.525, side * 0.063],
      ],
      [
        new T.ConeGeometry(0.03, 0.072, 4).scale(0.48, 1, 0.78),
        '#bd8c76',
        [0.181, 0.532, side * 0.063],
      ],
      [
        ellipsoid(0.017, 0.018, 0.012, 12),
        '#302a26',
        [0.264, 0.449, side * 0.078],
      ],
      [
        ellipsoid(0.004, 0.004, 0.004, 8),
        '#e9e2cd',
        [0.271, 0.455, side * 0.088],
      ],
    )
  }
  return coloredModel(parts)
}

export function dogTail() {
  return coloredModel([
    [rod([-0.26, 0.313, 0], [-0.354, 0.384, 0.018], 0.042, 0.046), coat],
    [rod([-0.354, 0.384, 0.018], [-0.385, 0.468, 0.039], 0.046, 0.037), coat],
    [rod([-0.385, 0.468, 0.039], [-0.343, 0.515, 0.061], 0.037, 0.028), cream],
    [ellipsoid(0.042, 0.026, 0.025), cream, [-0.322, 0.512, 0.063]],
  ])
}
