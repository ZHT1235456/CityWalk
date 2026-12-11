import type { Frame } from './types'

export interface DepthImage {
  width: number
  height: number
  range: number
  samples: Uint16Array
}

export const noReturn = 65535
export const lastReturn = noReturn - 1
export type DepthReceiver = (image: DepthImage | null) => void
export type Scan = NonNullable<Frame['perception']['depth']>

// Both views and their legend use this fixed, near-to-far transfer function.
// The last entry of the lookup table is reserved for a missing return.
const stops = [
  '#fff3ad',
  '#ffc070',
  '#f47e66',
  '#c35280',
  '#874b91',
  '#574887',
  '#354778',
]
export const depthGradient = `linear-gradient(to right, ${stops.join(', ')})`
const palette = new Uint8Array(256 * 3)
const colors = stops.map((color) =>
  [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16)),
)
for (let i = 0; i <= 254; i++) {
  const at = (i * (colors.length - 1)) / 254,
    left = Math.min(colors.length - 2, Math.floor(at))
  for (let channel = 0; channel < 3; channel++) {
    const a = colors[left][channel],
      b = colors[left + 1][channel]
    palette[i * 3 + channel] = Math.round(a + (b - a) * (at - left))
  }
}
palette.set([20, 32, 47], 255 * 3)

export function navigationImage(scan: Scan): DepthImage {
  return {
    width: scan.width,
    height: scan.height,
    range: scan.range,
    samples: Uint16Array.from(scan.bytes, (code) =>
      code === 255 ? noReturn : Math.round((code * lastReturn) / 255),
    ),
  }
}

export function rangeAt(image: DepthImage, u: number, v: number) {
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width)))
  const y = Math.min(
    image.height - 1,
    Math.max(0, Math.floor(v * image.height)),
  )
  const sample = image.samples[y * image.width + x]
  return sample === noReturn ? null : (sample * image.range) / lastReturn
}

export function paintDepth(
  image: DepthImage,
  pixels: ImageData,
  contours: boolean,
) {
  const { width, height, samples, range } = image
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i]
    const color =
      value === noReturn ? 255 : Math.round((value * 254) / lastReturn)
    let line = 0
    if (
      contours &&
      value !== noReturn &&
      i % width < width - 1 &&
      i < width * (height - 1)
    ) {
      // Mark metre contours only across a continuous surface. A gap between a
      // person and the pavement must never acquire intermediate ranges.
      const right = samples[i + 1],
        down = samples[i + width]
      const footprint =
        (Math.max(Math.abs(value - right), Math.abs(value - down)) * range) /
        lastReturn
      if (
        right !== noReturn &&
        down !== noReturn &&
        footprint > 0.002 &&
        footprint < 0.22
      ) {
        const metres = (value * range) / lastReturn
        line =
          0.23 *
          Math.max(
            0,
            1 - Math.abs(metres - Math.round(metres)) / (0.8 * footprint),
          )
      }
    }
    const p = i * 4,
      c = color * 3
    for (let k = 0; k < 3; k++)
      pixels.data[p + k] = palette[c + k] + (252 - palette[c + k]) * line
    pixels.data[p + 3] = 255
  }
}
