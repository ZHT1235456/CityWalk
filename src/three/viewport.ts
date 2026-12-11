import * as T from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { districtLighting, type StreetLight } from './districtLighting'
import { StreetCamera } from './streetCamera'
import { lens } from './streetLens'
import { SurfaceDepth } from './surfaceDepth'
import type { DepthReceiver } from '../depthImage'
import {
  layers,
  type CameraMode,
  type City,
  type Frame,
  type Layer,
} from '../types'
import { buildCity } from './city'
import { GroundSurface } from './groundSurface'
import { disposeGraph, point } from './geometry'
import { RobotRig } from './robot'
import { loadPortraits } from './portraits'
import { Overlays } from './overlays'
import { startupStatus } from '../startup'

export class Viewport {
  private renderer: T.WebGLRenderer
  private scene = new T.Scene()
  private camera = new T.PerspectiveCamera(42, 1, 0.18, 4200)
  private controls: OrbitControls
  private robot = new RobotRig()
  private groups = Object.fromEntries(
    Object.keys(layers).map((k) => [k, new T.Group()]),
  ) as Record<Layer, T.Group>
  private eyeSurface: CanvasRenderingContext2D | null = null
  private refreshShadow = true
  private nextEyeFrame = 0
  private settledEyeTime = NaN
  private depthSensor?: SurfaceDepth
  private depthReceiver: DepthReceiver | null = null
  private depthPending = false
  private motionCloseup = false
  private depthGeneration = 0
  private depthTime = NaN
  private nextDepthFrame = 0
  private diagnostics: T.Group[] = [
    'global',
    'local',
    'footholds',
    'cloud',
    'semantic',
  ].map((key) => this.groups[key as Layer])
  private overlay?: Overlays
  private resize: ResizeObserver
  private previous?: Frame
  private latest?: Frame
  private received = 0
  private interval = 100
  private key = 0
  private dead = false
  private initial = true
  private mode: CameraMode = 'block'
  private phase: StreetLight = 'dusk'
  private streetCamera?: StreetCamera
  private optics: ReturnType<typeof lens>
  private lighting: ReturnType<typeof districtLighting>
  private interacting = false
  private lastDraw = performance.now()
  private target = new T.Vector3()
  private anchor = new T.Vector3()
  private opticalFocus = new T.Vector3()
  private contact: T.Mesh
  private start = performance.now()
  private count = 0
  private onLost: (ev: Event) => void
  constructor(
    private host: HTMLElement,
    private tags: HTMLElement,
    private onStats: (fps: number) => void,
    private fail: (s: string) => void,
    private firstDraw?: () => void,
  ) {
    this.renderer = new T.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
      alpha: false,
      powerPreference: 'high-performance',
    })
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = T.PCFSoftShadowMap
    this.renderer.toneMapping = T.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 0.96
    this.host.appendChild(this.renderer.domElement)
    this.renderer.domElement.setAttribute('aria-label', '连续步行环境')
    this.onLost = (e) => {
      e.preventDefault()
      fail('WebGL 图形上下文中断，请重新载入场景')
    }
    this.renderer.domElement.addEventListener('webglcontextlost', this.onLost)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.minDistance = 0.9
    this.controls.maxDistance = 1600
    this.controls.maxPolarAngle = Math.PI * 0.493
    this.camera.position.set(-88, 10, -546)
    this.controls.target.set(-85, 8, -544)
    for (const g of Object.values(this.groups)) this.scene.add(g)
    this.scene.background = new T.Color('#c3d4d8')
    this.lighting = districtLighting(this.scene, this.renderer, .00185)
    this.optics = lens(this.renderer)
    this.scene.add(this.robot.root, this.robot.cargo, this.robot.tray)
    this.controls.addEventListener('start', () => { this.interacting = true })
    this.controls.addEventListener('end', () => {
      this.interacting = false
      if (this.mode === 'block')
        this.streetCamera?.adopt(this.camera.position.clone().sub(this.controls.target))
    })
    this.view('block')
    const c = document.createElement('canvas')
    c.width = c.height = 96
    const ctx = c.getContext('2d')!
    const shadow = ctx.createRadialGradient(48, 48, 0, 48, 48, 48)
    shadow.addColorStop(0, 'rgba(24,29,29,.53)')
    shadow.addColorStop(0.45, 'rgba(24,29,29,.27)')
    shadow.addColorStop(1, 'rgba(24,29,29,0)')
    ctx.fillStyle = shadow
    ctx.fillRect(0, 0, 96, 96)
    this.contact = new T.Mesh(
      new T.PlaneGeometry(0.97, 0.72),
      new T.MeshBasicMaterial({
        map: new T.CanvasTexture(c),
        transparent: true,
        depthWrite: false,
      }),
    )
    this.contact.rotation.x = -Math.PI / 2
    this.scene.add(this.contact)
    this.resize = new ResizeObserver(() => this.size())
    this.resize.observe(host)
    this.size()
  }
  async load(city: City) {
    const surface = new GroundSurface(city)
    const { solids, envelopes, plantings } = buildCity(city, this.groups, surface, this.lighting.nightfall)
    this.streetCamera = new StreetCamera(envelopes, plantings, city.circuit.frontage)
    startupStatus('正在载入行人与机器人…')
    const faces = await loadPortraits()
    if (this.dead) {
      disposeGraph(faces.group)
      return
    }
    this.overlay = new Overlays(this.groups, city, this.tags, surface, faces.portraits)
    await this.robot.load()
    if (this.dead) {
      disposeGraph(this.robot.root)
      return
    }
    if (this.latest) this.setFrame(this.latest)
    this.draw()
    return solids
  }
  setEyeCanvas(canvas: HTMLCanvasElement | null) {
    this.eyeSurface = canvas?.getContext('2d', { alpha: false }) ?? null
    this.nextEyeFrame = 0
    this.settledEyeTime = NaN
  }
  setDepthReceiver(receive: DepthReceiver | null) {
    this.depthReceiver = receive
    this.depthGeneration++
    this.depthTime = NaN
    this.nextDepthFrame = 0
  }
  private size() {
    this.settledEyeTime = NaN
    const w = this.host.clientWidth,
      h = this.host.clientHeight
    if (!w || !h) return
    // Keep the pixel grid fixed while walking. Resampling the whole image
    // every time the frame rate crosses a threshold makes distant windows pulse.
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      1.65,
      Math.sqrt((1600 * 900) / (w * h)),
    )
    this.renderer.setDrawingBufferSize(w, h, ratio)
    this.optics.resize()
    this.start = performance.now()
    this.count = 0
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }
  show(active: Record<Layer, boolean>) {
    this.settledEyeTime = NaN
    for (const k of Object.keys(this.groups) as Layer[])
      this.groups[k].visible = active[k]
  }
  setFrame(f: Frame) {
    const now = performance.now()
    if (
      this.latest?.errand?.phase !== f.errand?.phase ||
      this.latest?.scene !== f.scene ||
      this.latest?.status !== f.status
    )
      this.settledEyeTime = NaN
    if (
      this.latest?.scene === f.scene &&
      this.latest.timestamp === f.timestamp &&
      this.latest.status === f.status
    ) {
      this.latest = f
      this.overlay?.set(f)
      return
    }
    const jump =
      !this.latest ||
      this.latest.scene !== f.scene ||
      Math.abs(f.timestamp - this.latest.timestamp) > 1.8 ||
      f.timestamp < this.latest.timestamp
    this.previous = jump ? f : this.latest
    this.interval = jump
      ? 100
      : T.MathUtils.clamp(
          ((f.timestamp - this.previous!.timestamp) * 1000) / f.rate,
          25,
          280,
        )
    this.latest = f
    this.received = now
    if (jump) {
      this.initial = true
      this.depthGeneration++
      this.depthTime = NaN
    }
    this.overlay?.set(f)
  }
  view(mode: CameraMode) {
    this.mode = mode
    this.controls.enablePan = mode !== 'block'
    this.controls.minDistance = mode === 'block' ? .4 : .9
    this.controls.maxDistance = mode === 'block' ? 55 : 1600
    this.controls.enableDamping = mode !== 'block'
    this.camera.fov = mode === 'block' ? 33 : 42
    this.camera.updateProjectionMatrix()
    if (mode === 'block') this.streetCamera?.reset()
    if (mode !== 'orbit') this.initial = true
  }
  illuminate(phase: StreetLight) {
    this.phase = phase
    this.lighting.set(phase)
    this.refreshShadow = true
    this.settledEyeTime = NaN
    this.nextEyeFrame = 0
  }
  private drawEye(frame: Frame, fraction: number) {
    const context = this.eyeSurface
    const now = performance.now()
    if (
      !context ||
      document.hidden ||
      now < this.nextEyeFrame ||
      (fraction === 1 && this.settledEyeTime === frame.timestamp)
    )
      return
    const target = context.canvas
    const source = this.renderer.domElement
    const width = Math.min(
      448,
      source.width,
      Math.round(
        target.clientWidth * Math.min(window.devicePixelRatio || 1, 1.5),
      ),
    )
    if (!width || !target.clientHeight) return
    const height = Math.min(
      source.height,
      Math.round((width * target.clientHeight) / target.clientWidth),
    )
    if (!height) return
    if (target.width !== width || target.height !== height) {
      target.width = width
      target.height = height
    }
    // The inset occupies few display pixels. Resolve the street at a slightly
    // higher resolution before shrinking it so railings and mullions stay even.
    const sampling = Math.min(1.5, source.width / width, source.height / height)
    const renderWidth = Math.round(width * sampling)
    const renderHeight = Math.round(height * sampling)
    const camera = this.robot.headCamera
    if (camera.aspect !== width / height) {
      camera.aspect = width / height
      camera.updateProjectionMatrix()
    }
    // Draw into a small corner of the existing WebGL buffer, copy that patch,
    // then render the main camera normally. Both cameras share all city meshes.
    const gl = this.renderer
    const scale = gl.getPixelRatio()
    const visibility = this.diagnostics.map((group) => group.visible)
    const shadows = gl.shadowMap.autoUpdate
    try {
      for (const group of this.diagnostics) group.visible = false
      gl.shadowMap.autoUpdate = this.refreshShadow
      gl.setScissorTest(true)
      gl.setScissor(0, 0, renderWidth / scale, renderHeight / scale)
      gl.setViewport(0, 0, renderWidth / scale, renderHeight / scale)
      gl.render(this.scene, camera)
      context.imageSmoothingQuality = 'high'
      context.drawImage(
        source,
        0,
        source.height - renderHeight,
        renderWidth,
        renderHeight,
        0,
        0,
        width,
        height,
      )
    } finally {
      this.diagnostics.forEach((group, i) => {
        group.visible = visibility[i]
      })
      gl.shadowMap.autoUpdate = shadows
      gl.setScissorTest(false)
      gl.setViewport(0, 0, this.host.clientWidth, this.host.clientHeight)
    }
    this.nextEyeFrame = now + 1000 / 18
    this.settledEyeTime = fraction === 1 ? frame.timestamp : NaN
  }
  private drawSurfaceDepth(a: Frame, b: Frame, u: number, now: number) {
    const receive = this.depthReceiver, scan = b.perception.depth
    if (!receive || this.depthPending || document.hidden || now < this.nextDepthFrame ||
      !scan?.bytes.length || b.sensors?.depth === false) return
    const stamp = T.MathUtils.lerp(a.timestamp, b.timestamp, u)
    if (stamp === this.depthTime) return
    this.depthTime = stamp
    this.nextDepthFrame = now + 1000 / 12
    this.depthPending = true
    const generation = this.depthGeneration
    const groups = Object.values(this.groups)
    const visibility = groups.map(group => group.visible)
    try {
      // Presentation layers can be hidden in the main view. A distance scan
      // still sees physical objects and never measures navigation overlays.
      for (const group of groups) group.visible = !this.diagnostics.includes(group)
      const sensor = this.depthSensor ??= new SurfaceDepth(this.renderer)
      void sensor.read(this.scene, this.robot.headCamera, scan.range).then(image => {
        if (!this.dead && generation === this.depthGeneration) receive(image)
      }, () => {
        if (!this.dead && generation === this.depthGeneration) receive(null)
      }).finally(() => { this.depthPending = false })
    } catch {
      this.depthPending = false
      receive(null)
    } finally {
      groups.forEach((group, i) => { group.visible = visibility[i] })
    }
  }
  private draw = () => {
    if (this.dead) return
    this.key = requestAnimationFrame(this.draw)
    const now = performance.now()
    const dt = Math.min(.12,(now-this.lastDraw)/1000)
    this.lastDraw = now
    const a = this.previous,
      b = this.latest
    if (a && b) {
      const u = Math.min(1, (performance.now() - this.received) / this.interval)
      this.robot.update(a, b, u)
      const base = this.robot.root.position,
        center =
          a.robot.trackingPosition && b.robot.trackingPosition
            ? this.target.lerpVectors(
                point(a.robot.trackingPosition),
                point(b.robot.trackingPosition),
                u,
              )
            : this.target.copy(base)
      center.y += 0.02
      if (this.mode === 'block' && this.streetCamera) {
        const closeup = !!b.maneuver && ['performing','balancing','recovering','returning','stopped'].includes(b.maneuver.phase)
        if (closeup !== this.motionCloseup) {
          if (closeup) {
            const heading=b.robot.rotation[2]+(b.maneuver?.kind === 'side' ? .22 : 1.22)
            this.streetCamera.adopt(new T.Vector3(4.9*Math.cos(heading),1.0,-4.9*Math.sin(heading)))
          } else this.streetCamera.reset()
          this.initial=true
          this.motionCloseup=closeup
        }
        if (!this.interacting)
          this.streetCamera.place(center, this.camera.position, this.controls.target, dt, this.initial)
        this.initial = false
        this.anchor.copy(center)
      } else if (this.initial) {
        if (this.mode === 'top') {
          const box = new T.Box3().setFromPoints(
            b.navigation.globalRoute.map((p) => point(p)),
          )
          const mid = box.getCenter(new T.Vector3()),
            size = box.getSize(new T.Vector3())
          const dist = Math.max(
            25,
            Math.max(size.z, size.x / this.camera.aspect) * 1.52,
          )
          this.controls.target.copy(mid)
          this.camera.position
            .copy(mid)
            .add(new T.Vector3(0, dist, dist * 0.21))
        } else {
          const az = b.robot.rotation[2] + 0.46
          const distance = b.mode === 'STAIR_CLIMB' ? 4.65 : 3.32
          const height = b.mode === 'STAIR_CLIMB' ? 1.1 : 0.43
          this.controls.target.copy(center)
          this.camera.position
            .copy(center)
            .add(
              new T.Vector3(
                Math.cos(az) * distance,
                height,
                -Math.sin(az) * distance,
              ),
            )
        }
        this.anchor.copy(center)
        this.initial = false
      } else if (this.mode === 'follow') {
        const delta = center.clone().sub(this.anchor)
        this.camera.position.add(delta)
        this.controls.target.add(delta)
        this.anchor.copy(center)
      }
      this.lighting.move(center)
      this.contact.position.copy(point(b.robot.position, 0.024))
      this.controls.update()
      this.camera.updateMatrixWorld()
      this.overlay?.animate(
        a,
        b,
        u,
        this.camera,
        this.host.clientWidth,
        this.host.clientHeight,
        (2 *
          this.camera.position.distanceTo(this.controls.target) *
          Math.tan((this.camera.fov * Math.PI) / 360)) /
          this.host.clientHeight,
        !!this.depthReceiver,
      )
      this.drawEye(b, u)
      this.drawSurfaceDepth(a, b, u, now)
    }
    if (this.mode === 'block' && b)
      this.optics.draw(this.scene, this.camera, -this.opticalFocus.copy(this.target).applyMatrix4(this.camera.matrixWorldInverse).z, .72, this.phase === 'dusk')
    else this.renderer.render(this.scene, this.camera)
    this.refreshShadow = false
    if (b && this.firstDraw) {
      this.firstDraw()
      this.firstDraw = undefined
    }
    this.count++
    if (now - this.start > 1200) {
      const fps = Math.round((this.count * 1000) / (now - this.start))
      this.onStats(fps)
      this.start = now
      this.count = 0
    }
  }
  dispose() {
    this.dead = true
    this.eyeSurface = null
    this.depthReceiver = null
    cancelAnimationFrame(this.key)
    this.resize.disconnect()
    this.controls.dispose()
    this.overlay?.dispose()
    this.renderer.domElement.removeEventListener(
      'webglcontextlost',
      this.onLost,
    )
    disposeGraph(this.scene)
    this.optics.dispose()
    this.depthSensor?.dispose()
    this.lighting.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
