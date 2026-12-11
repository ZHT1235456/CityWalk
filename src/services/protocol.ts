import { layers, presets, sceneInfo, type Frame } from '../types'

// Layout content is data only. The renderer looks up components and layers by these IDs.
const panelIds = new Set(
  Object.values(presets).flatMap((p) => [
    ...p.visiblePanels,
    ...p.collapsedPanels,
  ]),
)
const number = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x)
const vector = (x: unknown) =>
  Array.isArray(x) && x.length === 3 && x.every(number)
const orientation = (q: unknown) =>
  q === undefined ||
  (Array.isArray(q) &&
    q.length === 4 &&
    q.every(number) &&
    Math.abs(Math.hypot(...q) - 1) < 0.02)
const vectors = (x: unknown, max = 2048) =>
  Array.isArray(x) && x.length <= max && x.every(vector)
const record = (x: unknown) =>
  typeof x === 'object' && x !== null && !Array.isArray(x)
const members = (x: unknown, set: Set<string>) =>
  Array.isArray(x) &&
  x.length <= 24 &&
  x.every((k) => typeof k === 'string' && set.has(k))
const finiteMap = (x: unknown) =>
  record(x) && Object.keys(x!).length <= 128 && Object.values(x!).every(number)
const string = (x: unknown) => typeof x === 'string'
const named = (x: { id: string; position: unknown; kind: string }) =>
  x && string(x.id) && string(x.kind) && vector(x.position)

export function readFrame(input: unknown): Frame {
  const f = input as Frame
  const invalid = () => {
    throw new Error('不兼容的 CityWalk 状态帧（协议 v1）')
  }
  if (
    !f ||
    f.version !== 1 ||
    f.source !== 'SIMULATION' ||
    !Object.hasOwn(sceneInfo, f.scene) ||
    !Object.hasOwn(presets, f.mode) ||
    !['preview', 'paused', 'running', 'complete'].includes(f.status) ||
    ![f.timestamp, f.duration, f.rate].every(number) ||
    f.timestamp < 0 ||
    f.duration <= 0
  )
    return invalid()
  const errand = f.errand
  const motion = f.maneuver
  if (
    motion != null &&
    (!record(motion) ||
      !['front', 'side', 'back', 'reflex'].includes(motion.kind) ||
      ![
        'waiting',
        'performing',
        'balancing',
        'recovering',
        'returning',
        'completed',
        'stopped',
        'cancelled',
        'unavailable',
        'skipped',
      ].includes(motion.phase) ||
      !Number.isSafeInteger(motion.requestId) ||
      (motion.passed !== null && typeof motion.passed !== 'boolean'))
  )
    return invalid()
  if (
    errand != null &&
    (!record(errand) ||
      !['parcel', 'groceries'].includes(errand.kind) ||
      ![
        'outbound',
        'collecting',
        'returning',
        'completed',
        'cancelled',
      ].includes(errand.phase) ||
      !string(errand.facility) ||
      !['L', 'R'].includes(errand.hand) ||
      !vector(errand.pickup) ||
      !number(errand.remaining) ||
      errand.remaining < 0 ||
      !number(errand.handoff) ||
      errand.handoff < 0 ||
      errand.handoff > 1)
  )
    return invalid()
  const l = f.layout,
    r = f.robot,
    p = f.perception,
    n = f.navigation,
    t = f.terrain,
    s = f.safety,
    m = p?.semanticMap
  if (
    !l ||
    !Object.values(presets).some((v) => v.preset === l.preset) ||
    l.focus !== 'three_scene' ||
    !members(l.visiblePanels, panelIds) ||
    !members(l.collapsedPanels, panelIds) ||
    !members(l.priority, new Set([...panelIds, 'three_scene'])) ||
    !members(l.layers, new Set(Object.keys(layers))) ||
    !['normal', 'compact'].includes(l.density) ||
    !['scene', 'panel'].includes(l.alertPosition)
  )
    return invalid()
  if (
    !r ||
    ![r.position, r.rotation, r.velocity, r.com].every(vector) ||
    !finiteMap(r.jointStates) ||
    !orientation(r.quaternion) ||
    (r.trackingPosition !== undefined && !vector(r.trackingPosition)) ||
    (r.cadence !== undefined && !number(r.cadence)) ||
    (r.midPose !== undefined &&
      (!record(r.midPose) ||
        !number(r.midPose.from) ||
        !number(r.midPose.baseHeight) ||
        !orientation(r.midPose.quaternion) ||
        !vector(r.midPose.position) ||
        !vector(r.midPose.rotation) ||
        !finiteMap(r.midPose.jointStates))) ||
    ![r.baseHeight, r.speed, r.gaitPhase, r.motionError].every(number) ||
    ![r.model, r.policy, r.target, r.state].every(string) ||
    !Array.isArray(r.feet) ||
    r.feet.length !== 2 ||
    !r.feet.every(
      (x) =>
        ['L', 'R'].includes(x.foot) &&
        vector(x.position) &&
        vector(x.target) &&
        typeof x.contact === 'boolean' &&
        (x.support === undefined ||
          ['heel', 'flat', 'toe', 'swing'].includes(x.support)) &&
        number(x.predictionError),
    )
  )
    return invalid()
  if (
    !n ||
    !vectors(n.globalRoute) ||
    n.globalRoute.length < 2 ||
    !vectors(n.history) ||
    !vectors(n.selectedTrajectory) ||
    !number(n.station) ||
    !number(n.length) ||
    !string(n.selected) ||
    !Array.isArray(n.localCandidates) ||
    n.localCandidates.length > 30 ||
    !n.localCandidates.every(
      (c) => string(c.id) && number(c.risk) && vectors(c.path),
    )
  )
    return invalid()
  const scan = p?.depth
  if (
    scan != null &&
    (!Number.isSafeInteger(scan.width) ||
      scan.width < 1 ||
      !Number.isSafeInteger(scan.height) ||
      scan.height < 1 ||
      !number(scan.range) ||
      scan.range <= 0 ||
      !Array.isArray(scan.bytes) ||
      (scan.bytes.length !== 0 &&
        scan.bytes.length !== scan.width * scan.height) ||
      !scan.bytes.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))
  )
    return invalid()
  if (
    !p ||
    !vectors(p.pointCloud, 12000) ||
    !Array.isArray(p.pedestrians) ||
    p.pedestrians.length > 120 ||
    !p.pedestrians.every(
      (o) => named(o) && vector(o.velocity) && vectors(o.prediction),
    ) ||
    (p.actors !== undefined &&
      (!Array.isArray(p.actors) ||
        p.actors.length > 120 ||
        !p.actors.every(
          (o) =>
            named(o) &&
            vector(o.velocity) &&
            vectors(o.prediction) &&
            (o.yaw === undefined || number(o.yaw)) &&
            (o.phase === undefined || number(o.phase)) &&
            (o.owner === undefined || string(o.owner)),
        ))) ||
    !m ||
    !number(m.instances) ||
    !number(m.voxelCount) ||
    (m.points !== undefined && !vectors(m.points, 400)) ||
    !Array.isArray(m.objects) ||
    m.objects.length > 300 ||
    !m.objects.every(
      (o) =>
        named(o) &&
        vectors(o.history) &&
        number(o.lastSeen) &&
        number(o.firstSeen),
    ) ||
    !Array.isArray(m.relations) ||
    !m.relations.every(
      (e) => string(e.source) && string(e.target) && string(e.relation),
    )
  )
    return invalid()
  if (
    !t ||
    !finiteMap(t.predictedPose) ||
    !vectors(t.elevationMap) ||
    !vectors(t.footTrails?.L) ||
    !vectors(t.footTrails?.R) ||
    !number(t.stepHeight) ||
    !number(t.terrainRisk) ||
    !Array.isArray(t.predictedFootholds) ||
    t.predictedFootholds.length !== 2 ||
    !t.predictedFootholds.every(
      (h) =>
        vector(h.position) &&
        ['L', 'R'].includes(h.foot) &&
        number(h.confidence),
    )
  )
    return invalid()
  if (
    !s ||
    !['SAFE', 'CAUTION', 'STOP'].includes(s.level) ||
    !number(s.risk) ||
    !vectors(s.riskZones) ||
    ![s.minimumDistance, s.predictedDistance].every(
      (x) => x === null || number(x),
    ) ||
    !Array.isArray(f.fixtures) ||
    f.fixtures.length > 100 ||
    !f.fixtures.every(
      (o) => named(o) && [o.yaw, o.height, o.width, o.length].every(number),
    ) ||
    !Array.isArray(f.events) ||
    !f.events.every((x) => number(x.time) && Object.hasOwn(presets, x.mode))
  )
    return invalid()
  return f
}
