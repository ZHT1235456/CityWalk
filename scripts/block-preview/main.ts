import * as T from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { gunzipSync } from 'fflate'
import { RobotRig } from '../../src/three/robot'
import { Pedestrians } from '../../src/three/pedestrians'
import { loadPortraits } from '../../src/three/portraits'
import type { Circuit, Frame, Person, Grid, Vec } from '../../src/types'
import { makeBlock } from './block'
import { lighting, lens } from './camera'

const $ = <K extends HTMLElement>(selector: string) =>
  document.querySelector<K>(selector)!
const setup = JSON.parse($('#data').textContent!) as {
  bays: NonNullable<Circuit['frontage']>['bays']
  joints: string[]
  samples: number[][]
  stride: number
}

function resources() {
  const entries = JSON.parse($('#assets').textContent!) as Record<
    string,
    [string, string]
  >
  $('#assets').remove()
  const urls = new Map<string, string>()
  const local = (name: string) => {
    let url = urls.get(name)
    if (!url) {
      const [type, encoded] = entries[name]
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
      url = URL.createObjectURL(
        new Blob([gunzipSync(bytes) as BlobPart], { type }),
      )
      urls.set(name, url)
      delete entries[name]
    }
    return url
  }
  T.DefaultLoadingManager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url
    return local(url.slice(url.lastIndexOf('/') + 1))
  })
  return local
}

// A closed pavement circuit has a tangent at both ends of every straight.
// Angles are in the simulator's east/north convention and y is rendered upwards.
function track(distance: number, half = 37.5, near = -0.62, radius = 1.12) {
  const straight = 2 * half,
    bend = Math.PI * radius,
    total = 2 * (straight + bend)
  let s = T.MathUtils.euclideanModulo(distance, total)
  if (s < straight) return { x: -half + s, z: near, yaw: 0 }
  s -= straight
  if (s < bend) {
    const a = s / radius
    return {
      x: half + radius * Math.sin(a),
      z: near + radius * (1 - Math.cos(a)),
      yaw: -a,
    }
  }
  s -= bend
  if (s < straight) return { x: half - s, z: near + 2 * radius, yaw: -Math.PI }
  const a = (s - straight) / radius
  return {
    x: -half - radius * Math.sin(a),
    z: near + radius * (1 + Math.cos(a)),
    yaw: Math.PI - a,
  }
}
function route(scene: T.Scene) {
  const p: number[] = [],
    indices: number[] = [],
    stations: number[] = [],
    total = 150 + 2 * Math.PI * 1.12,
    steps = 520
  for (let i = 0; i <= steps; i++) {
    const s = track((total * i) / steps)
    for (const k of [-0.048, 0.048]) {
      p.push(s.x + k * Math.sin(s.yaw), 0.196, s.z + k * Math.cos(s.yaw))
      stations.push((total * i) / steps)
    }
    if (i) {
      const a = 2 * i - 2
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(p, 3))
  g.setIndex(indices)
  g.setAttribute('station', new T.Float32BufferAttribute(stations, 1))
  const pathMat = new T.ShaderMaterial({
    uniforms: { progress: { value: 0 }, circuit: { value: total } },
    transparent: true,
    side: T.DoubleSide,
    depthWrite: false,
    vertexShader:
      'attribute float station; varying float chain;void main(){chain=station;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying float chain;uniform float progress,circuit;void main(){
      float offset=mod(chain-progress+circuit*.5,circuit)-circuit*.5;
      float alpha=smoothstep(-6.,.2,offset)*(1.-smoothstep(10.,26.,offset));
      float pulse=.5+.5*cos(offset*2.0);
      gl_FragColor=vec4(mix(vec3(.64,.267,.081),vec3(1.36,.74,.29),pulse*.56),alpha*.90);}`,
  })
  const strip = new T.Mesh(g, pathMat)
  strip.renderOrder = 2
  scene.add(strip)
  const a = new T.Shape()
  a.moveTo(0.25, 0)
  a.lineTo(-0.11, 0.14)
  a.lineTo(-0.04, 0)
  a.lineTo(-0.11, -0.14)
  a.closePath()
  const geom = new T.ShapeGeometry(a).rotateX(-Math.PI / 2),
    mat = new T.MeshBasicMaterial({ color: '#ffbc70', side: T.DoubleSide })
  const arrows = Array.from({ length: 6 }, () => {
    const m = new T.Mesh(geom, mat)
    scene.add(m)
    return m
  })
  return (s: number) => {
    pathMat.uniforms.progress.value = s
    arrows.forEach((m, i) => {
      const at = track(s + 1.28 + i * 1.65)
      m.position.set(at.x, 0.201, at.z)
      m.rotation.y = at.yaw
    })
  }
}

function resident(
  id: number,
  dist: number,
  time: number,
  speed: number,
  z: number,
  role = 'resident',
): Person {
  const a = track(dist, 47, z, 0.77)
  return {
    id: 'P-' + id,
    kind: 'pedestrian',
    name: '行人',
    role: role as Person['role'],
    position: [a.x, -a.z, 0.18],
    velocity: [speed * Math.cos(a.yaw), speed * Math.sin(a.yaw), 0],
    yaw: a.yaw,
    phase: ((time * speed) / 1.17 + id * 0.277) * 2 * Math.PI,
    prediction: [],
  }
}
const crowdRows = [
  [0, 35, 0.53, 2.1],
  [6, 17, 0.73, -2.82],
  [7, 58, 0.91, -2.7],
  [3, 129, 0.62, -3.02],
  [12, 143, 0.71, -2.6],
  [9, 21, 0, -3.94],
  [18, 48, 0, -4.21],
  [11, 64, 0.65, 2.33],
  [29, 81, 0.7, -2.5],
  [35, 162, 0.43, 2.26],
  [24, 178, 0.61, -2.75],
  [13, 25.9, 0, -3.99],
]
function sample(t: number) {
  const travel = 6.2 + t * 0.98,
    pose = track(travel),
    phase =
      T.MathUtils.euclideanModulo((t * 0.98) / setup.stride, 1) *
      setup.samples.length
  const j = Math.floor(phase),
    a = setup.samples[j],
    b = setup.samples[(j + 1) % setup.samples.length],
    u = phase - j
  const value = (i: number) => T.MathUtils.lerp(a[i], b[i], u)
  const joints: Record<string, number> = {}
  setup.joints.forEach((k, i) => {
    joints[k] = value(i + 5)
  })
  const actors = crowdRows.map(([id, start, v, z]) =>
    resident(
      id,
      start + t * v,
      t,
      v,
      z,
      id === 0 ? 'senior' : !v ? 'shopper' : 'resident',
    ),
  )
  const owner = actors[0],
    heading = owner.yaw!,
    cs = Math.cos(heading),
    sn = Math.sin(heading)
  actors.push({
    ...owner,
    id: 'D-0',
    name: '散步的狗',
    kind: 'dog',
    owner: 'P-0',
    position: [
      owner.position[0] + 0.8 * cs + 0.86 * sn,
      owner.position[1] + 0.8 * sn - 0.86 * cs,
      0.18,
    ],
    phase: owner.phase! * 1.5,
  })
  const sway = value(1)
  const robot = {
    position: [
      pose.x - Math.sin(pose.yaw) * sway,
      -pose.z + Math.cos(pose.yaw) * sway,
      0.18,
    ] as Vec,
    baseHeight: value(0),
    rotation: [value(2), value(3), pose.yaw + value(4)] as Vec,
    jointStates: joints,
  }
  // These are the presentation fields read by the two production rigs.
  return {
    frame: { robot, perception: { actors } } as Frame,
    travel,
    center: new T.Vector3(pose.x, 1.04, pose.z),
  }
}
type View = 'block' | 'follow' | 'eye'
const icons = {
  pause: '<path d="M8 5v14m8-14v14" stroke-width="3"/>',
  play: '<path d="m8 5 10 7-10 7z" fill="currentColor" stroke="none"/>',
}

async function start() {
  const local = resources(),
    host = $('#stage')
  const renderer = new T.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  })
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFSoftShadowMap
  renderer.domElement.tabIndex = 0
  renderer.domElement.setAttribute('aria-label', '拖动旋转，滚轮缩放')
  host.append(renderer.domElement)
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(31, 1, 0.16, 168)
  const manager = T.DefaultLoadingManager
  const texturing = new Promise<void>((resolve, reject) => {
    manager.onLoad = resolve
    manager.onError = () => reject(Error('街区资源读取失败'))
  })
  manager.itemStart('block-preview')
  const optics = lens(renderer),
    lights = lighting(scene, renderer),
    block = makeBlock(scene, setup.bays)
  const path = route(scene),
    rig = new RobotRig(),
    crowdGroup = new T.Group()
  scene.add(rig.root, crowdGroup)
  $('#progress').textContent = '正在载入行人与步行机器人'
  const [heads] = await Promise.all([
    loadPortraits(),
    rig.load('walker', local('walker.json')),
    Promise.resolve().then(() => manager.itemEnd('block-preview')),
    texturing,
  ])
  const grid: Grid = {
    x: -100,
    y: -100,
    step: 200,
    cols: 2,
    rows: 2,
    values: [0.18, 0.18, 0.18, 0.18],
    originAltitude: 0,
  }
  const people = new Pedestrians(
    crowdGroup,
    grid,
    { height: () => 0.18 },
    heads.portraits,
  )
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enablePan = false
  controls.enableDamping = true
  controls.dampingFactor = 0.105
  controls.rotateSpeed = 0.54
  controls.minPolarAngle = 0.29
  controls.maxPolarAngle = Math.PI * 0.475
  const media = matchMedia('(prefers-reduced-motion: reduce)')
  let playing = !media.matches,
    view: View = 'block',
    dusk = true,
    dirty = true,
    t = 0,
    previous = performance.now()
  let lastCenter = sample(0).center
  const setView = (next: View) => {
    view = next
    controls.enabled = view !== 'eye'
    const center = sample(t).center
    controls.minDistance = next === 'follow' ? 2 : 14
    controls.maxDistance = next === 'follow' ? 16 : 60
    controls.minAzimuthAngle = next === 'follow' ? -Infinity : -1.16
    controls.maxAzimuthAngle = next === 'follow' ? Infinity : 1.16
    if (next !== 'eye') {
      controls.target
        .copy(center)
        .add(
          next === 'block'
            ? new T.Vector3(-1.7, 2.46, -2.78)
            : new T.Vector3(0, -0.08, 0),
        )
      camera.position
        .copy(controls.target)
        .add(
          next === 'block'
            ? new T.Vector3(-23, 21.5, 26.4)
            : new T.Vector3(3.55, 1.6, 5.4),
        )
      camera.fov = next === 'block' ? 31 : 37
      camera.updateProjectionMatrix()
      controls.update()
    }
    document
      .querySelectorAll<HTMLButtonElement>('[data-view]')
      .forEach((b) =>
        b.setAttribute('aria-pressed', String(b.dataset.view === view)),
      )
    lastCenter = center
    dirty = true
  }
  const setSky = (value: boolean) => {
    dusk = value
    lights.set(+value)
    block(+value)
    dirty = true
    document
      .querySelectorAll<HTMLButtonElement>('[data-sky]')
      .forEach((b) =>
        b.setAttribute(
          'aria-pressed',
          String((b.dataset.sky === 'dusk') === value),
        ),
      )
  }
  const playback = () => {
    const btn = $<HTMLButtonElement>('#play'),
      label = playing ? '暂停行走' : '继续行走'
    btn.title = label
    btn.setAttribute('aria-label', label)
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      icons[playing ? 'pause' : 'play'] +
      '</svg>'
    dirty = true
    previous = performance.now()
  }
  $('#play').onclick = () => {
    playing = !playing
    playback()
  }
  document
    .querySelectorAll<HTMLButtonElement>('[data-view]')
    .forEach((b) => (b.onclick = () => setView(b.dataset.view as View)))
  document
    .querySelectorAll<HTMLButtonElement>('[data-sky]')
    .forEach((b) => (b.onclick = () => setSky(b.dataset.sky === 'dusk')))
  $('#home').onclick = () => setView('block')
  const help = $<HTMLDialogElement>('#help')
  $('#info').onclick = () => help.showModal()
  window.addEventListener('keydown', (e) => {
    if (
      e.code === 'Space' &&
      !e.repeat &&
      !help.open &&
      (e.target === document.body || e.target === renderer.domElement)
    ) {
      e.preventDefault()
      playing = !playing
      playback()
    }
  })
  media.addEventListener('change', (e) => {
    if (e.matches) {
      playing = false
      playback()
    }
  })
  controls.addEventListener('change', () => {
    dirty = true
  })
  const resize = () => {
    const w = host.clientWidth,
      h = host.clientHeight
    renderer.setPixelRatio(
      Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(1450000 / (w * h))),
    )
    renderer.setSize(w, h, false)
    camera.aspect = rig.headCamera.aspect = w / h
    camera.updateProjectionMatrix()
    rig.headCamera.near = 0.055
    rig.headCamera.far = 168
    rig.headCamera.updateProjectionMatrix()
    optics.resize()
    dirty = true
  }
  new ResizeObserver(resize).observe(host)
  resize()
  setSky(true)
  setView('block')
  playback()
  function draw(now: number) {
    const dt = Math.min(0.08, Math.max(0, (now - previous) / 1000))
    previous = now
    if (document.hidden) return
    const moving = playing && !help.open
    if (moving) t += dt
    if (!dirty && !moving && !controls.update()) return
    const { frame, center, travel } = sample(t)
    rig.update(frame, frame, 1)
    rig.root.updateWorldMatrix(true, true)
    if (view !== 'eye') {
      const delta = center.clone().sub(lastCenter)
      camera.position.add(delta)
      controls.target.add(delta)
      controls.update()
    }
    lastCenter = center
    const active = view === 'eye' ? rig.headCamera : camera
    people.update(frame, frame, 1, active.getWorldPosition(new T.Vector3()))
    path(travel)
    lights.move(center.x)
    optics.draw(
      scene,
      active,
      view === 'eye' ? 7 : camera.position.distanceTo(center),
      view === 'block' ? 1 : view === 'follow' ? 0.42 : 0,
      dusk,
    )
    dirty = false
  }
  draw(previous)
  $('#load').hidden = true
  $('.bar').hidden = false
  $('#info').hidden = false
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    renderer.setAnimationLoop(null)
    failure('图形上下文中断，请重新打开预览。')
  })
  renderer.setAnimationLoop(draw)
}
function failure(message: string) {
  $('#load').hidden = false
  $('#progress').textContent = message
  $('.track').hidden = true
  $('#retry').hidden = false
  $('#retry').onclick = () => location.reload()
}
start().catch((e) => {
  console.error(e)
  failure('街景载入失败，请使用支持 WebGL 2 的 Edge 或 Chrome 打开。')
})
