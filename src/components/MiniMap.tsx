import { useEffect, useRef } from 'react'
import type { City, Frame, XY } from '../types'

// The HUD uses the exact same ENU data as the 3D scene.
export function MiniMap({
  city,
  frame,
}: {
  city: City | null
  frame: Frame | null
}) {
  const ref = useRef<HTMLCanvasElement>(null),
    base = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    if (!city) return
    const c = document.createElement('canvas')
    c.width = 450
    c.height = 288
    const ctx = c.getContext('2d')!,
      bounds = city.bounds
    const project = ([x, y]: XY): XY => [
      ((x - bounds[0]) / (bounds[2] - bounds[0])) * 450,
      ((bounds[3] - y) / (bounds[3] - bounds[1])) * 288,
    ]
    const path = (r: XY[]) => {
      ctx.beginPath()
      r.forEach((p, i) => {
        const [x, y] = project(p)
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
      })
    }
    ctx.fillStyle = '#e4e7dc'
    ctx.fillRect(0, 0, 450, 288)
    for (const a of city.land) {
      path(a.ring)
      ctx.fillStyle = a.kind === 'water' ? '#a8c6cb' : '#d1dac6'
      ctx.fill()
    }
    for (const b of city.buildings) {
      path(b.ring)
      ctx.fillStyle = '#c3c7be'
      ctx.fill()
      ctx.lineWidth = 0.7
      ctx.strokeStyle = '#abb1a7'
      ctx.stroke()
    }
    for (const r of city.roads) {
      path(r.p)
      ctx.strokeStyle = r.width >= 7 ? '#c1c4bd' : '#d0d4ca'
      ctx.lineWidth = r.width >= 7 ? 1.8 : 0.85
      ctx.stroke()
    }
    base.current = c
  }, [city])
  useEffect(() => {
    const c = ref.current,
      back = base.current
    if (!c || !back || !city) return
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.drawImage(back, 0, 0)
    if (!frame) return
    const [x0, y0, x1, y1] = city.bounds
    const pos = (p: number[]) => [
      ((p[0] - x0) / (x1 - x0)) * 450,
      ((y1 - p[1]) / (y1 - y0)) * 288,
    ]
    const path = frame.navigation.globalRoute
    ctx.beginPath()
    path.forEach((p, i) => {
      const [x, y] = pos(p)
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
    })
    ctx.lineWidth = 3
    ctx.strokeStyle = '#b6693d'
    ctx.stroke()
    const moving = !window.matchMedia('(prefers-reduced-motion: reduce)')
      .matches
    const spacing = 30
    let station = 0,
      next = 6 + (moving ? (frame.timestamp * 12) % spacing : 0)
    ctx.lineWidth = 1.9
    ctx.strokeStyle = '#ffe0a2'
    ctx.beginPath()
    for (let i = 1; i < path.length; i++) {
      const [ax, ay] = pos(path[i - 1]),
        [bx, by] = pos(path[i])
      const length = Math.hypot(bx - ax, by - ay)
      if (length < 0.01) continue
      const dx = (bx - ax) / length,
        dy = (by - ay) / length
      while (next < station + length) {
        const cx = ax + (next - station) * dx,
          cy = ay + (next - station) * dy
        ctx.moveTo(cx - 4 * dx - 2.8 * dy, cy - 4 * dy + 2.8 * dx)
        ctx.lineTo(cx, cy)
        ctx.lineTo(cx - 4 * dx + 2.8 * dy, cy - 4 * dy - 2.8 * dx)
        next += spacing
      }
      station += length
    }
    ctx.stroke()
    const [ex, ey] = pos(path[path.length - 1])
    ctx.strokeStyle = '#9d623d'
    ctx.lineWidth = 2
    ctx.strokeRect(ex - 3, ey - 3, 6, 6)
    const task = frame.errand
    if (task && (task.phase === 'outbound' || task.phase === 'collecting')) {
      const [mx, my] = pos(task.pickup)
      ctx.beginPath()
      ctx.arc(mx, my, 6, 0, 2 * Math.PI)
      ctx.fillStyle = '#cb6d36'
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = '#fff9e9'
      ctx.stroke()
    }
    const [x, y] = pos(frame.robot.position)
    const yaw = frame.robot.rotation[2]
    const heading = Math.atan2(
      (-Math.sin(yaw) * 288) / (y1 - y0),
      (Math.cos(yaw) * 450) / (x1 - x0),
    )
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(heading)
    ctx.fillStyle = '#363f39'
    ctx.beginPath()
    ctx.moveTo(9, 0)
    ctx.lineTo(-6, -5)
    ctx.lineTo(-3, 0)
    ctx.lineTo(-6, 5)
    ctx.closePath()
    ctx.fill()
    ctx.strokeStyle = '#2d2d2d'
    ctx.stroke()
    ctx.restore()
    ctx.beginPath()
    ctx.arc(x, y, 13, 0, Math.PI * 2)
    ctx.strokeStyle = '#586b5e88'
    ctx.stroke()
  }, [frame, city])
  return (
    <canvas
      ref={ref}
      width={450}
      height={288}
      aria-label="步行环线与当前位置"
    />
  )
}
