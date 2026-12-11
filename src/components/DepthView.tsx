import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { ChevronDown, Crosshair } from 'lucide-react'
import {
  depthGradient,
  navigationImage,
  paintDepth,
  rangeAt,
  type DepthImage,
  type DepthReceiver,
  type Scan,
} from '../depthImage'

interface Props {
  scan?: Scan
  enabled: boolean
  replay: boolean
  canReconstruct: boolean
  connect: (receiver: DepthReceiver | null) => void
}

export function DepthView({
  scan,
  enabled,
  replay,
  canReconstruct,
  connect,
}: Props) {
  const [source, setSource] = useState<'surface' | 'navigation'>(
    replay ? 'navigation' : 'surface',
  )
  const [point, setPoint] = useState({ x: 0.5, y: 0.65 })
  const [value, setValue] = useState('—')
  const [failed, setFailed] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const raster = useRef<DepthImage | null>(null)
  const pixels = useRef<ImageData | null>(null)
  const probe = useRef(point)
  const readoutId = useId()
  const available = enabled && !!scan?.bytes.length
  const dense = source === 'surface' && (!replay || canReconstruct)
  const readPoint = useCallback(() => {
    if (!raster.current) {
      setValue('—')
      return
    }
    const metres = rangeAt(raster.current, probe.current.x, probe.current.y)
    setValue(metres === null ? '无回波' : `${metres.toFixed(1)} m`)
  }, [])
  const show = useCallback(
    (image: DepthImage) => {
      const el = canvas.current
      const ctx = el?.getContext('2d', { alpha: false })
      if (!el || !ctx) return
      if (
        !pixels.current ||
        el.width !== image.width ||
        el.height !== image.height ||
        pixels.current.width !== image.width ||
        pixels.current.height !== image.height
      ) {
        el.width = image.width
        el.height = image.height
        pixels.current = ctx.createImageData(image.width, image.height)
      }
      paintDepth(image, pixels.current, dense)
      ctx.putImageData(pixels.current, 0, 0)
      raster.current = image
      readPoint()
    },
    [dense, readPoint],
  )

  useEffect(() => {
    raster.current = null
    setValue('—')
    if (!available || !dense) return
    connect((image) => {
      if (image) show(image)
      else {
        setFailed(true)
        setSource('navigation')
      }
    })
    return () => connect(null)
  }, [available, dense, connect, show])

  useEffect(() => {
    if (available && !dense && scan) show(navigationImage(scan))
  }, [available, dense, scan, show])

  function move(x: number, y: number) {
    const image = raster.current
    if (!image) return
    // Snap the mark to the centre of the pixel that supplies the readout.
    const cell = (u: number, n: number) =>
      (Math.min(n - 1, Math.max(0, Math.floor(u * n))) + 0.5) / n
    probe.current = { x: cell(x, image.width), y: cell(y, image.height) }
    setPoint(probe.current)
    readPoint()
  }
  function pick(event: PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    move(
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    )
  }
  function key(event: KeyboardEvent<HTMLCanvasElement>) {
    const image = raster.current
    if (!image) return
    const p = probe.current
    const step = event.shiftKey ? 5 : 1
    switch (event.key) {
      case 'ArrowLeft':
        move(p.x - step / image.width, p.y)
        break
      case 'ArrowRight':
        move(p.x + step / image.width, p.y)
        break
      case 'ArrowUp':
        move(p.x, p.y - step / image.height)
        break
      case 'ArrowDown':
        move(p.x, p.y + step / image.height)
        break
      case 'Home':
        move(0.5, 0.5)
        break
      default:
        return
    }
    event.preventDefault()
  }

  if (!available || !scan)
    return (
      <div className="depth-off">
        {enabled && replay
          ? '本帧未记录深度'
          : !enabled
            ? '深度相机关闭'
            : '暂无深度采样'}
      </div>
    )
  const metric = dense ? '沿视线至可见表面的距离' : '导航射线测得的水平距离'
  return (
    <div className="depth-media">
      <div className="depth-toolbar">
        <label className="depth-source">
          <select
            aria-label="深度来源"
            value={dense ? 'surface' : 'navigation'}
            onChange={(e) => {
              setFailed(false)
              setSource(
                e.target.value === 'navigation' ? 'navigation' : 'surface',
              )
            }}
          >
            <option value="surface" disabled={replay && !canReconstruct}>
              {replay ? '表面重建' : '表面测距'}
            </option>
            <option value="navigation">
              {replay ? '录制采样' : '导航采样'}
            </option>
          </select>
          <ChevronDown aria-hidden="true" />
        </label>
        <span className="depth-reading" title={metric}>
          <Crosshair aria-hidden="true" />
          <output id={readoutId} aria-live="off" aria-label="测点距离">
            {value}
          </output>
        </span>
      </div>
      <div className="depth-field">
        <div className={'depth-plane' + (dense ? '' : ' sampled')}>
          <canvas
            key={dense ? 'surface' : 'navigation'}
            className="depth-view"
            ref={canvas}
            width={dense ? 384 : scan.width}
            height={dense ? 216 : scan.height}
            tabIndex={0}
            role="img"
            aria-label={`${metric}，点选或用方向键移动测点`}
            title="点击或拖动选择测点，方向键可微调"
            aria-describedby={readoutId}
            onKeyDown={key}
            onPointerDown={(e) => {
              e.currentTarget.focus({ preventScroll: true })
              e.currentTarget.setPointerCapture(e.pointerId)
              pick(e)
            }}
            onPointerMove={(e) => {
              if (e.buttons & 1) pick(e)
            }}
          />
          <i
            aria-hidden="true"
            className="depth-probe"
            style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
          />
        </div>
      </div>
      <div
        className="depth-key"
        aria-label={`近处暖色，远处冷色，量程 ${scan.range} 米`}
      >
        <div className="depth-ruler">
          <i style={{ backgroundImage: depthGradient }} />
          <div>
            {[0, 1, 2, 3].map((n) => (
              <span key={n}>
                {Number(((scan.range * n) / 3).toFixed(1))}
                {n === 3 ? ' m' : ''}
              </span>
            ))}
          </div>
        </div>
        <span className="depth-miss">
          <i />
          无回波
        </span>
      </div>
      {failed && (
        <small className="depth-note">表面测距暂不可用，已显示导航采样</small>
      )}
    </div>
  )
}
