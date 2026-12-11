import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  Activity,
  Camera,
  Building2,
  Sun,
  Sunset,
  ChevronDown,
  Crosshair,
  Download,
  Footprints,
  History,
  Layers3,
  Map as MapIcon,
  Maximize2,
  Orbit,
  Pause,
  Play,
  Package,
  ShoppingBasket,
  Power,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react'
import { MiniMap } from './components/MiniMap'
import { DepthView } from './components/DepthView'
import type { DepthReceiver } from './depthImage'
import { Recording } from './services/backends'
import { useEngine } from './services/useEngine'
import { revealStreet, startupStatus } from './startup'
import type { StreetLight } from './three/districtLighting'
import { Viewport } from './three/viewport'
import {
  actions,
  formatTime,
  layers,
  type CameraMode,
  type City,
  type Frame,
  type Layer,
  type SolidRow,
} from './types'

const initialLayers: Record<Layer, boolean> = {
  buildings: true,
  roads: true,
  ground: true,
  people: true,
  obstacles: true,
  global: true,
  local: true,
  footholds: false,
  cloud: false,
  semantic: false,
}
const kinds: Record<string, string> = {
  column: '立柱',
  bollard: '路桩',
  pedestrian: '行人',
  dog: '犬只',
  leash: '牵引绳',
  arcade: '沿街商铺',
  rest: '街边休息处',
  tree: '树干',
  bench: '座椅',
  vehicle: '车辆',
  structure: '建筑构件',
  step: '阶梯护栏',
  lintel: '限高架',
  block: '路障',
  bin: '垃圾桶',
  sign: '标牌',
  locker: '快递柜',
  market: '菜摊',
}
const phases = { heel: '脚跟', flat: '全掌', toe: '前掌', swing: '摆动' }
function Workstation({ exit }: { exit: () => void }) {
  const host = useRef<HTMLDivElement>(null),
    tags = useRef<HTMLDivElement>(null),
    view = useRef<Viewport | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const [solids, setSolids] = useState<SolidRow[] | null>(null),
    [city, setCity] = useState<City | null>(null)
  const {
    frame: f,
    replaying,
    send,
    replay,
    returnLive,
    record,
    progress: loadProgress,
    message,
    setMessage,
  } = useEngine(solids)
  const [fps, setFps] = useState(0),
    [error, setError] = useState(''),
    [camera, setCamera] = useState<CameraMode>('block'),
    [light, setLight] = useState<StreetLight>('dusk')
  const [active, setActive] = useState(initialLayers),
    [drawer, setDrawer] = useState<
      'layers' | 'files' | 'credits' | 'tasks' | null
    >(null)
  const [mapOpen, setMapOpen] = useState(false),
    [tele, setTele] = useState(true),
    [vision, setVision] = useState<'color' | 'depth'>('color')
  const attachEye = useCallback((el: HTMLCanvasElement | null) => {
    view.current?.setEyeCanvas(el)
  }, [])
  const attachDepth = useCallback((receive: DepthReceiver | null) => {
    view.current?.setDepthReceiver(receive)
  }, [])
  const [requested, setRequested] = useState<
    Partial<Record<'depth' | 'lidar' | 'semantics', boolean>>
  >({})
  useEffect(() => {
    if (!f) return
    setRequested((old) =>
      Object.keys(old).some(
        (k) =>
          old[k as keyof typeof old] === f.sensors?.[k as keyof typeof old],
      )
        ? Object.fromEntries(
            Object.entries(old).filter(
              ([k, v]) => f.sensors?.[k as keyof typeof old] !== v,
            ),
          )
        : old,
    )
  }, [f?.sensors])
  const [seek, setSeek] = useState<number | null>(null)
  useEffect(() => {
    if (error || message)
      startupStatus((error || message).replace(/^Error: /, ''), true)
    else if (loadProgress) startupStatus(loadProgress)
  }, [loadProgress, error, message])
  useEffect(() => {
    let alive = true
    let v: Viewport | undefined
    Promise.all(
      ['/assets/city/district.json', '/assets/city/circuit.json'].map(
        async (url) => {
          const r = await fetch(url)
          if (!r.ok) throw Error('地图资源读取失败')
          return r.json()
        },
      ),
    )
      .then(async ([district, circuit]) => {
        if (!alive) return
        const data = { ...district, circuit } as City
        startupStatus('正在铺设街道与建筑…')
        // Allow the initial HTML and route to paint before creating WebGL resources.
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        )
        if (!alive) return
        v = new Viewport(
          host.current!,
          tags.current!,
          setFps,
          setError,
          revealStreet,
        )
        view.current = v
        v.show(initialLayers)
        setCity(data)
        const geometry = await v.load(data)
        if (alive && geometry) {
          startupStatus('正在准备步行仿真…')
          setSolids(geometry)
        }
      })
      .catch((e) => {
        if (alive) setError(String(e))
      })
    return () => {
      alive = false
      view.current = null
      v?.dispose()
    }
  }, [])
  useEffect(() => {
    if (f) view.current?.setFrame(f)
  }, [f])
  useEffect(() => {
    view.current?.show(active)
  }, [active])
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(null)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [])
  const selectCamera = (m: CameraMode) => {
    setCamera(m)
    view.current?.view(m)
  }
  const exitApp = async () => {
    if (isTauri()) {
      try {
        await getCurrentWindow().close()
      } catch (e) {
        setMessage(String(e))
      }
    } else exit()
  }
  const nav = f?.navigation,
    safety = f?.safety,
    depth = f?.perception.depth
  const playing = f?.status === 'running',
    dist = nav?.distance ?? nav?.station ?? 0
  const progress = Math.min(
    1,
    (nav?.station ?? 0) / Math.max(1, nav?.length ?? 1),
  )
  const goal = safety?.obstacleKind
    ? kinds[safety.obstacleKind] || '障碍物'
    : undefined
  const state = !f
    ? '准备中'
    : !playing
      ? '已暂停'
      : safety?.level === 'STOP'
        ? '等待净空'
        : goal
          ? '避让' + goal
          : f.robot.target === 'stairs'
            ? '跨阶行走'
            : '正常行走'
  const task = f?.errand
  const inTask =
    !!task && ['outbound', 'collecting', 'returning'].includes(task.phase)
  const maneuver = f?.maneuver
  const maneuverBusy =
    !!maneuver &&
    !['cancelled', 'completed', 'unavailable', 'skipped'].includes(
      maneuver.phase,
    )
  const reserved = inTask || maneuverBusy
  const motionName =
    maneuver?.kind === 'reflex'
      ? '受到碰撞'
      : maneuver
        ? actions[maneuver.kind]
        : ''
  const motionStatus =
    maneuver &&
    {
      waiting:
        maneuver.kind === 'reflex'
          ? '调整中'
          : playing
            ? '寻找空地'
            : '等待继续',
      performing: '执行中',
      balancing: '正在稳住身体',
      recovering: '正在自行起身',
      returning: '返回步行',
      completed:
        maneuver.kind === 'reflex'
          ? '已恢复站立'
          : maneuver.passed
            ? '已落地站稳'
            : '已恢复站立',
      stopped: '未能站稳，已停下',
      unavailable: '动作暂不可用',
      skipped: '未找到稳妥的落点，继续行走',
      cancelled: '已取消',
    }[maneuver.phase]
  const pickup = task?.kind === 'parcel' ? '快递柜' : '菜摊'
  const taskStatus =
    task &&
    {
      outbound: '前往' + pickup,
      collecting: task.kind === 'parcel' ? '正在取件' : '正在买菜',
      returning: '提货完成，返回步道',
      completed:
        task.kind === 'parcel' ? '快递已取，继续漫步' : '已买好菜，继续漫步',
      cancelled: '临时任务已取消',
    }[task.phase]
  const drawerTitles = {
    layers: '图层与传感器',
    files: '本地记录',
    credits: '资源署名',
    tasks: '临时任务',
  }
  const groups = useMemo(() => Object.entries(layers) as [Layer, string][], [])
  return (
    <main className="station">
      <header className="topbar">
        <div className="identity">
          <div className="wordmark">CityWalk</div>
        </div>
        <div className="head-actions">
          <button
            onClick={() => setDrawer(drawer === 'tasks' ? null : 'tasks')}
            aria-expanded={drawer === 'tasks'}
          >
            <ShoppingBasket />
            临时任务
          </button>
          <button
            onClick={() => setDrawer(drawer === 'layers' ? null : 'layers')}
            aria-expanded={drawer === 'layers'}
          >
            <Layers3 />
            图层
          </button>
          <button
            onClick={() => setDrawer(drawer === 'files' ? null : 'files')}
            aria-expanded={drawer === 'files'}
          >
            <History />
            记录
          </button>
          <button className="exit" onClick={exitApp} aria-label="退出应用">
            <Power />
          </button>
        </div>
      </header>
      <section className="workspace">
        <div className="viewport" ref={host} />
        <div className="tags" ref={tags} />
        {f && (message || error) && (
          <div className="notice" role="alert">
            {message || error}
            {error && (
              <button onClick={() => window.location.reload()}>重新载入</button>
            )}
            <button
              onClick={() => {
                setMessage('')
                setError('')
              }}
              aria-label="关闭消息"
            >
              <X />
            </button>
          </div>
        )}
        {f && (
          <div className="journey-card">
            <div className="eyeline">
              <span className="live-dot" />
              {maneuverBusy && maneuver?.phase !== 'waiting'
                ? playing
                  ? maneuver.kind === 'reflex'
                    ? '调整身体'
                    : '执行临时任务'
                  : '已暂停'
                : task?.phase === 'collecting'
                  ? '停靠取货'
                  : state}
            </div>
            <div className="journey-meta">
              <span>第 {nav?.lap ?? 1} 圈</span>
              <span>{(progress * 100).toFixed(0)}%</span>
            </div>
            <div className="track">
              <i style={{ width: progress * 100 + '%' }} />
            </div>
            <div className="loop-note">
              每圈 {((nav?.length ?? 0) / 1000).toFixed(2)} km
            </div>
            {maneuver && maneuver.phase !== 'cancelled' && (
              <div className="task-status" role="status">
                <Activity />
                <span>
                  {motionName} · {motionStatus}
                </span>
              </div>
            )}
            {task && task.phase !== 'cancelled' && (
              <div className="task-status">
                {task.kind === 'parcel' ? <Package /> : <ShoppingBasket />}
                <span>{taskStatus}</span>
                {task.phase === 'outbound' && (
                  <b>{Math.ceil(task.remaining)} m</b>
                )}
              </div>
            )}
          </div>
        )}
        <div className="view-tools">
          {(
            [
              ['block', Building2, '街区'],
              ['follow', Crosshair, '跟随'],
              ['orbit', Orbit, '自由'],
              ['top', Maximize2, '俯视'],
            ] as const
          ).map(([m, Icon, label]) => (
            <button
              key={m}
              onClick={() => selectCamera(m)}
              title={label}
              aria-label={label}
              aria-pressed={camera === m}
            >
              <Icon />
            </button>
          ))}
          <span className="tool-divider" />
          {(
            [
              ['day', Sun, '日光'],
              ['dusk', Sunset, '暮色'],
            ] as const
          ).map(([phase, Icon, label]) => (
            <button
              key={phase}
              title={label}
              aria-label={label}
              aria-pressed={light === phase}
              onClick={() => {
                setLight(phase)
                view.current?.illuminate(phase)
              }}
            >
              <Icon />
            </button>
          ))}
        </div>
        {f && !drawer && (
          <aside
            aria-label="机器人视角"
            className={'instrument ' + (tele ? '' : 'compact')}
          >
            <button
              className="instrument-title"
              onClick={() => setTele(!tele)}
              aria-expanded={tele}
              aria-label={tele ? '收起机器人视角' : '展开机器人视角'}
            >
              <Camera />
              机器人视角
              <ChevronDown />
            </button>
            {tele && (
              <>
                {vision === 'color' ? (
                  <canvas
                    className="eye-view"
                    ref={attachEye}
                    width={288}
                    height={162}
                    role="img"
                    aria-label="机器人第一人称实景"
                  />
                ) : (
                  <DepthView
                    key={replaying ? 'replay' : 'live'}
                    scan={depth}
                    enabled={f.sensors?.depth !== false}
                    replay={replaying}
                    canReconstruct={Array.isArray(f.perception.actors)}
                    connect={attachDepth}
                  />
                )}
                <div className="vision-controls">
                  <div
                    className="vision-switch"
                    role="group"
                    aria-label="画面类型"
                  >
                    <button
                      onClick={() => setVision('color')}
                      aria-pressed={vision === 'color'}
                    >
                      第一人称
                    </button>
                    <button
                      onClick={() => setVision('depth')}
                      aria-pressed={vision === 'depth'}
                    >
                      深度图
                    </button>
                  </div>
                  <span className="clearance">
                    {safety?.clearance != null ? (
                      <>
                        净空 <b>{safety.clearance.toFixed(2)} m</b>
                      </>
                    ) : (
                      '范围内无障碍'
                    )}
                  </span>
                </div>
                {vision === 'depth' && (
                  <dl>
                    <div>
                      <dt>导航前方占用概率</dt>
                      <dd>
                        {depth?.bytes.length
                          ? Math.round(depth.risk * 100) + '%'
                          : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt>已感知物体</dt>
                      <dd>{depth?.bytes.length ? `${depth.hits} 个` : '—'}</dd>
                    </div>
                    <div>
                      <dt>局部动作</dt>
                      <dd>{actions[f.robot.target] || f.robot.target}</dd>
                    </div>
                  </dl>
                )}
                <div className="gait">
                  <Footprints />
                  {f.robot.feet.map((foot) => (
                    <span
                      key={foot.foot}
                      className={foot.contact ? 'grounded' : ''}
                    >
                      {foot.foot === 'L' ? '左脚' : '右脚'}{' '}
                      <b>
                        {foot.support
                          ? phases[foot.support]
                          : foot.contact
                            ? '着地'
                            : '摆动'}
                      </b>
                    </span>
                  ))}
                </div>
              </>
            )}
          </aside>
        )}
        {city && f && (
          <div className={'map-box ' + (mapOpen ? 'open' : '')}>
            <button
              onClick={() => setMapOpen(!mapOpen)}
              aria-expanded={mapOpen}
            >
              <MapIcon />
              路线总览
              <ChevronDown />
            </button>
            {mapOpen && (
              <>
                <MiniMap city={city} frame={f} />
                <button
                  className="map-credit"
                  onClick={() => setDrawer('credits')}
                  aria-label="地图来源与许可"
                >
                  © OpenStreetMap · 来源与许可
                </button>
              </>
            )}
          </div>
        )}
        {drawer && (
          <section className="drawer" aria-label={drawerTitles[drawer]}>
            <header>
              <b>{drawerTitles[drawer]}</b>
              <button aria-label="关闭面板" onClick={() => setDrawer(null)}>
                <X />
              </button>
            </header>
            {drawer === 'tasks' ? (
              <>
                {inTask && (
                  <p className="task-readout">
                    {taskStatus}
                    {task?.phase === 'outbound' &&
                      ' · ' + Math.ceil(task.remaining) + ' m'}
                  </p>
                )}
                <button
                  disabled={!f || replaying || reserved}
                  onClick={() => {
                    send({ type: 'errand', kind: 'parcel' })
                    setDrawer(null)
                  }}
                >
                  <Package />
                  去取快递
                </button>
                <button
                  disabled={!f || replaying || reserved}
                  onClick={() => {
                    send({ type: 'errand', kind: 'groceries' })
                    setDrawer(null)
                  }}
                >
                  <ShoppingBasket />
                  去买菜
                </button>
                {(['front', 'side', 'back'] as const).map((kind) => (
                  <button
                    key={kind}
                    disabled={!f || replaying || reserved}
                    onClick={() => {
                      send({ type: 'maneuver', kind })
                      setDrawer(null)
                    }}
                  >
                    <Activity />
                    {actions[kind]}
                  </button>
                ))}
                {(task?.phase === 'outbound' ||
                  (maneuver?.phase === 'waiting' &&
                    maneuver.kind !== 'reflex')) &&
                  !replaying && (
                    <button
                      onClick={() => {
                        send({ type: 'cancel_errand' })
                        setDrawer(null)
                      }}
                    >
                      <X />
                      取消任务
                    </button>
                  )}
                {replaying && <p>返回实时行走后可以派发任务。</p>}
              </>
            ) : drawer === 'layers' ? (
              <>
                <div className="switches">
                  {groups.map(([k, v]) => (
                    <label key={k}>
                      {v}
                      <input
                        type="checkbox"
                        checked={active[k]}
                        onChange={() =>
                          setActive((a) => ({ ...a, [k]: !a[k] }))
                        }
                      />
                    </label>
                  ))}
                </div>
                <div className="sensor-options">
                  {(
                    [
                      ['depth', '深度相机'],
                      ['lidar', '激光雷达'],
                      ['semantics', '语义地图更新'],
                    ] as const
                  ).map(([k, v]) => (
                    <label key={k}>
                      {v}
                      <input
                        type="checkbox"
                        disabled={replaying || !f}
                        checked={requested[k] ?? f?.sensors?.[k] ?? true}
                        onChange={(e) => {
                          const value = e.target.checked
                          setRequested((old) => ({ ...old, [k]: value }))
                          send({ type: 'sensor', sensor: k, value })
                        }}
                      />
                    </label>
                  ))}
                </div>
              </>
            ) : drawer === 'files' ? (
              <>
                <p>自动保留最近两分钟的仿真记录。</p>
                <button
                  disabled={!replaying && record.current.frames.length < 2}
                  onClick={() => {
                    if (replaying) returnLive()
                    else replay()
                    setDrawer(null)
                  }}
                >
                  <History />
                  {replaying ? '返回实时行走' : '回放最近记录'}
                </button>
                <button
                  disabled={record.current.frames.length < 2}
                  onClick={() => record.current.export()}
                >
                  <Download />
                  导出记录
                </button>
                <button onClick={() => input.current?.click()}>
                  <Upload />
                  打开记录
                </button>
                <input
                  type="file"
                  hidden
                  ref={input}
                  accept=".json,.gz"
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    try {
                      replay(await Recording.import(file))
                      setDrawer(null)
                    } catch (err) {
                      setMessage(String(err))
                    }
                  }}
                />
              </>
            ) : (
              <>
                <p>
                  地图 © OpenStreetMap 贡献者，ODbL 1.0。高程来自 Mapzen
                  Terrain Tiles。地表材质来自 Poly Haven，CC0。行走参考来自 CMU
                  Motion Capture Database，NSF EIA-0196217。机器人几何模型采用
                  BSD 三条款许可。
                </p>
                <details>
                  <summary>来源与许可全文</summary>
                  <iframe src="/notices.html" title="本地资源许可" />
                </details>
              </>
            )}
          </section>
        )}
      </section>
      <footer className="transport">
        <div className="play-controls">
          <button
            className="primary"
            disabled={!f}
            onClick={() => send({ type: playing ? 'pause' : 'start' })}
          >
            {playing ? <Pause /> : <Play />}
            {playing ? '暂停' : '继续'}
          </button>
          <button
            title="重置行走"
            aria-label="重置行走"
            onClick={() => send({ type: 'reset' })}
          >
            <RotateCcw />
          </button>
        </div>
        {replaying ? (
          <label className="scrub">
            回放位置
            <input
              aria-label="回放位置"
              type="range"
              min="0"
              max={f?.duration || 1}
              step=".1"
              value={seek ?? f?.timestamp ?? 0}
              onChange={(e) => setSeek(+e.target.value)}
              onPointerUp={(e) => {
                send({ type: 'seek', value: +e.currentTarget.value })
                setSeek(null)
              }}
              onKeyUp={(e) => {
                send({ type: 'seek', value: +e.currentTarget.value })
                setSeek(null)
              }}
            />
          </label>
        ) : (
          <div className="metric">
            <small>累计路程</small>
            <b>
              {(dist / 1000).toFixed(3)} <em>km</em>
            </b>
          </div>
        )}
        <div className="metric">
          <small>行走时长</small>
          <b>{formatTime(f?.timestamp ?? 0)}</b>
        </div>
        <div className="metric pace">
          <small>速度</small>
          <b>
            {(f?.robot.speed ?? 0).toFixed(2)} <em>m/s</em>
          </b>
        </div>
        <div className="footer-end">
          <span className="fps">{fps} FPS</span>
          <select
            aria-label="播放倍率"
            value={f?.rate || 1}
            onChange={(e) => send({ type: 'rate', value: +e.target.value })}
          >
            {[0.5, 1, 2, 4, 8].map((v) => (
              <option value={v} key={v}>
                {v}×
              </option>
            ))}
          </select>
        </div>
      </footer>
    </main>
  )
}
export default function App() {
  const [closed, setClosed] = useState(false)
  return closed ? (
    <main className="closed">
      <h1>行走已结束</h1>
      <button onClick={() => window.location.reload()}>重新打开</button>
    </main>
  ) : (
    <Workstation exit={() => setClosed(true)} />
  )
}
