import type { Placement } from './geometry'

type Span = [left: number, right: number, bottom: number, top: number]

// Keep one visible copy of each wall rectangle when adjoining OSM building
// parts share a boundary. Vertical overhangs and the taller part still render.
export function visibleWalls(input: Placement[]) {
  const groups = new Map<
    string,
    { east: number; north: number; covered: Span[] }
  >()
  const pieces: Placement[] = [],
    sources: number[] = [],
    offsets: number[] = []
  let hiddenArea = 0
  for (const [i, wall] of input.entries()) {
    const yaw = wall.yaw || 0,
      c = Math.cos(yaw),
      s = Math.sin(yaw)
    const reverse = c < -1e-7 || (Math.abs(c) < 1e-7 && s < 0)
    const e = reverse ? -c : c,
      n = reverse ? -s : s
    const [x, y, z] = wall.p,
      [width, height, thickness] = wall.s
    const key = [
      Math.round(e * 10000),
      Math.round(n * 10000),
      Math.round((-n * x - e * z) * 30),
      Math.round(thickness * 1000),
    ].join(',')
    let group = groups.get(key)
    if (!group) {
      group = { east: e, north: n, covered: [] }
      groups.set(key, group)
    }
    const mid = group.east * x - group.north * z
    const full: Span = [
      mid - width / 2,
      mid + width / 2,
      y - height / 2,
      y + height / 2,
    ]
    let fragments: Span[] = [full]
    for (const other of group.covered) {
      const next: Span[] = []
      for (const cell of fragments) {
        const [a, b, h, k] = cell
        const l = Math.max(a, other[0]),
          r = Math.min(b, other[1]),
          bottom = Math.max(h, other[2]),
          top = Math.min(k, other[3])
        if (r - l < 0.0005 || top - bottom < 0.0005) {
          next.push(cell)
          continue
        }
        hiddenArea += (r - l) * (top - bottom)
        if (l - a > 0.0005) next.push([a, l, h, k])
        if (b - r > 0.0005) next.push([r, b, h, k])
        if (bottom - h > 0.0005) next.push([l, r, h, bottom])
        if (k - top > 0.0005) next.push([l, r, top, k])
      }
      fragments = next
      if (!fragments.length) break
    }
    group.covered.push(full)
    for (const [a, b, h, k] of fragments) {
      const shift = (a + b) / 2 - mid
      pieces.push({
        ...wall,
        p: [x + shift * group.east, (h + k) / 2, z - shift * group.north],
        s: [b - a, k - h, thickness],
      })
      sources.push(i)
      offsets.push(reverse ? full[1] - b : a - full[0], h - full[2])
    }
  }
  return { pieces, sources, offsets, hiddenArea }
}
