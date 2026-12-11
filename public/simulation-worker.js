/* Standalone classic worker so WebView2 and browsers can load CPython offline. */
let py,
  frame,
  advance,
  command,
  timer,
  busy = false,
  last = 0,
  budget = 0
const pending = []
let motionId = 0,
  latestMotion,
  errandInProgress = false
const performances = { front: 0, side: 0, back: 0 }
function dispatchMotion(kind) {
  if (!Object.hasOwn(performances, kind)) return
  if (
    errandInProgress ||
    (latestMotion &&
      !['completed', 'cancelled', 'unavailable', 'skipped'].includes(
        latestMotion.phase,
      ))
  )
    return
  const requestId = ++motionId
  command(JSON.stringify({ type: 'maneuver', kind, requestId }))
  const current = emitFrame().maneuver
  if (
    current?.phase !== 'waiting' ||
    current.kind !== kind ||
    current.requestId !== requestId
  )
    return
  self.postMessage({
    type: 'solve_motion',
    task: kind,
    requestId,
    sequence: performances[kind],
  })
}

function acceptMotion(data) {
  if (
    data.requestId !== latestMotion?.requestId ||
    latestMotion.phase !== 'waiting'
  )
    return
  const ready = data.type === 'motion' && !data.declined
  const result = ready
    ? {
        parts: data.parts.map((p) => ({
          ...p,
          samples: Array.from(p.samples),
          contacts: Array.from(p.contacts),
          support: Array.from(p.support),
        })),
        joints: data.joints,
        settled: data.settled,
        passed: data.passed,
      }
    : {}
  command(
    JSON.stringify({
      type: ready
        ? 'maneuver_ready'
        : data.declined
          ? 'maneuver_skipped'
          : 'maneuver_unavailable',
      requestId: data.requestId,
      ...result,
    }),
  )
  emitFrame()
}

function emitFrame() {
  const data = JSON.parse(frame())
  const motion = data.maneuver
  if (
    motion?.kind === 'reflex' &&
    motion.collision &&
    latestMotion?.requestId !== motion.requestId
  ) {
    self.postMessage({
      type: 'solve_motion',
      operation: 'collision',
      collision: motion.collision,
      requestId: motion.requestId,
    })
  }
  if (motion) delete motion.collision
  if (
    Object.hasOwn(performances, latestMotion?.kind) &&
    latestMotion?.phase === 'waiting' &&
    data.maneuver?.requestId === latestMotion.requestId &&
    [
      'performing',
      'balancing',
      'recovering',
      'returning',
      'completed',
      'stopped',
    ].includes(data.maneuver.phase)
  )
    performances[latestMotion.kind]++
  latestMotion = data.maneuver
  errandInProgress = ['outbound', 'collecting', 'returning'].includes(
    data.errand?.phase,
  )
  self.postMessage({ type: 'frame', data })
  return data
}
async function boot(solids) {
  importScripts('/runtime-loader.js')
  const restore = await prepareRuntimeAssets()
  self.postMessage({ type: 'progress', message: '正在启动步行仿真…' })
  importScripts('/runtime/pyodide.js')
  try {
    py = await loadPyodide({ indexURL: '/runtime/', fullStdLib: false })
  } finally {
    restore()
  }
  const get = async (url) => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(url + ' · ' + response.status)
    return response
  }
  const [archive, district, circuit, model] = await Promise.all([
    get('/runtime/citywalk.zip').then((r) => r.arrayBuffer()),
    get('/assets/city/district.json').then((r) => r.json()),
    get('/assets/city/circuit.json').then((r) => r.json()),
    get('/assets/walker.json').then((r) => r.text()),
  ])
  py.FS.writeFile('/citywalk.zip', new Uint8Array(archive))
  py.globals.set(
    'world_json',
    JSON.stringify({ dem: district.dem, circuit, solids }),
  )
  py.globals.set('model_json', model)
  py.runPython(`import sys, json
sys.path.insert(0, '/citywalk.zip')
from backend.engine import Engine, wire_json
engine = Engine(json.loads(world_json), json.loads(model_json))
def next_frame():
    return wire_json(engine.frame())
def handle(raw):
    engine.command(json.loads(raw))
def tick(n):
    engine.advance(n)
`)
  frame = py.globals.get('next_frame')
  advance = py.globals.get('tick')
  command = py.globals.get('handle')
  pending.splice(0).forEach((c) => command(JSON.stringify(c)))
  let rate = emitFrame().rate
  last = performance.now()
  timer = setInterval(() => {
    try {
      const now = performance.now()
      budget += Math.min(400, now - last) * rate
      last = now
      const n = Math.floor(budget / 100)
      if (n) {
        budget -= n * 100
        advance(n)
        rate = emitFrame().rate
      }
    } catch (e) {
      clearInterval(timer)
      self.postMessage({ type: 'error', message: String(e) })
    }
  }, 25)
}
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      if (!busy) {
        busy = true
        await boot(data.solids || [])
      }
    } else if (command) {
      if (data.type === 'solved_motion') {
        acceptMotion(data.result)
        return
      }
      if (data.type === 'maneuver') {
        dispatchMotion(data.kind)
        return
      }
      if (
        data.type === 'reset' ||
        data.type === 'scene' ||
        data.type === 'cancel_errand'
      ) {
        motionId++
        if (data.type !== 'cancel_errand')
          for (const kind of Object.keys(performances)) performances[kind] = 0
      }
      command(JSON.stringify(data))
      last = performance.now()
      budget = 0
      emitFrame()
    } else pending.push(data)
  } catch (e) {
    self.postMessage({ type: 'error', message: String(e) })
  }
}
