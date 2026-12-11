// Dedicated offline MuJoCo worker. Targets drive torque-limited joint servos.
import loadMujoco from './assets/motor/mujoco.js'

const locationRoot = '/assets/motor/'
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
let mj,
  model,
  data,
  pack,
  reflexes,
  loading,
  job = 0
async function boot() {
  const read = async (name) => {
    const result = await fetch(locationRoot + name)
    if (!result.ok) throw Error('训练资源读取失败 · ' + name)
    return result
  }
  const [engine, xml, config, reflexConfig] = await Promise.all([
    loadMujoco({ locateFile: (name) => locationRoot + name }),
    read('walker.xml').then((r) => r.text()),
    read('policies.json').then((r) => r.json()),
    read('reflexes.json').then((r) => r.json()),
  ])
  mj = engine
  pack = config
  reflexes = reflexConfig
  model = mj.MjModel.from_xml_string(xml)
  data = new mj.MjData(model)
}

function jointTargets(p) {
  const [
    hip,
    knee,
    ankle,
    shoulder,
    elbow,
    spread,
    hips,
    asym = 0,
    roll = 0,
    arms = 0,
    armPitch = 0,
    waist = 0,
    bend = 0,
  ] = p
  const q = new Float64Array(24)
  q[12] = waist
  for (const [leg, arm, sign] of [
    [0, 13, 1],
    [6, 18, -1],
  ]) {
    q[leg] = hip - 0.45 * sign * asym
    q[leg + 1] = sign * hips + roll
    q[leg + 2] = sign * 0.235 * q[leg]
    q[leg + 3] = knee + sign * asym
    q[leg + 4] = ankle - 0.18 * sign * asym
    q[leg + 5] = -sign * 0.55 * hips - 0.28 * roll
    q[arm] = shoulder + sign * armPitch
    q[arm + 1] = sign * spread + arms
    q[arm + 3] = elbow + sign * bend
  }
  return q
}
function controller(task, p) {
  const entry = pack.tasks[task]
  if (task === 'balance')
    return {
      times: [0],
      targets: [jointTargets(p.slice(0, 7))],
      gains: p.slice(7),
      start: 0,
    }
  const times = [0],
    targets = [jointTargets(pack.neutral)],
    n = entry.timing.length
  entry.timing.forEach((seconds, i) =>
    times.push(times[i] + seconds * Math.exp(clamp(p[i], -0.65, 0.65))),
  )
  for (let i = n; i < p.length; i += entry.width)
    targets.push(jointTargets(p.slice(i, i + entry.width)))
  targets.push(targets[0])
  return {
    times,
    targets,
    gains: pack.gains,
    start: Math.round(times.at(-1) / pack.dt),
  }
}

function trial(
  task,
  params,
  condition,
  capture,
  landing = pack.tasks[task].landing,
  street = false,
  stopAt = null,
) {
  const dt = pack.dt,
    cfg = pack.tasks[task],
    steps =
      stopAt === null
        ? cfg.steps
        : Math.min(cfg.steps, Math.round(stopAt / dt)),
    flip = ['front', 'back', 'side'].includes(task)
  for (let i = 0; i < model.geom_friction.length; i += 3)
    model.geom_friction[i] = condition.friction
  mj.mj_resetData(model, data)
  data.qpos.set(condition.state.slice(1, 32))
  data.qvel.set(condition.state.slice(32))
  const q = data.qpos,
    v = data.qvel,
    sensors = data.sensordata,
    control = data.ctrl
  const warmstart = data.qacc_warmstart
  const plan = controller(task, params)
  const { times, targets, start } = plan
  const initialGains = landing ? [...plan.gains, 0, 0, 0, 0, 0, 0] : plan.gains
  const rest = jointTargets(pack.neutral)
  const landingPose = landing ? jointTargets(landing.slice(0, 7)) : null
  let gains = initialGains,
    landedAt = -1,
    landingWeight = 0
  if (condition.sideSign < 0) {
    const indices = [
      6, 7, 8, 9, 10, 11, 0, 1, 2, 3, 4, 5, 12, 18, 19, 20, 21, 22, 13, 14, 15,
      16, 17, 23,
    ]
    const signs = [
      1, -1, -1, 1, 1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, 1, -1, 1, -1, -1,
      1, -1, -1,
    ]
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]
      targets[i] = Float64Array.from(indices, (j, k) => row[j] * signs[k])
    }
  }
  const interval = 5,
    samples = capture
      ? new Float32Array((Math.ceil(steps / interval) + 1) * 31)
      : null
  const events = capture
    ? new Uint8Array(Math.ceil(steps / interval) + 1)
    : null
  const support = street ? new Float32Array(events.length * 9) : null
  if (street) support.set(condition.support)
  if (capture) samples.set(data.qpos, 0)
  let cursor = 1,
    segment = 0,
    pc = 0,
    rc = 0,
    unstable = -1,
    stableCount = 0,
    stableTail = 0,
    tailSum = 0,
    lastSum = 0
  let spin = 0,
    previous = null,
    flight = null,
    bestFlight = null,
    bodyHit = false,
    maxHeight = 0,
    maxVertical = -1,
    maxTail = 0,
    speed = 0
  const closeFlight = (end, footFirst) => {
    if (flight && end - flight.start >= 10) {
      const rotation = flight.last - flight.spin
      if (!bestFlight || rotation > bestFlight.rotation)
        bestFlight = {
          rotation,
          planeRms: Math.sqrt(flight.offSum / (end - flight.start)),
          projection: Math.sqrt(Math.max(0, 1 - flight.offMax)),
          seconds: (end - flight.start) * dt,
          apex: flight.apex,
          inverted: flight.inverted,
          feetFirst: footFirst,
          touchdown: footFirst ? (end + 1) * dt : null,
        }
    }
    flight = null
  }
  const hold = Math.round(0.4 / dt)
  let observedSteps = steps,
    fallenSteps = 0,
    firstBody = null
  const balanceOffset = new Float64Array(12)
  const impactOffset = new Float64Array(24)
  for (let i = 0; i < steps; i++) {
    const t = i * dt
    if (i >= start && (i - start) % 10 === 0) {
      warmstart.fill(0)
      if (landing) {
        if (i > 0 && landedAt < 0 && pack.feet.some((k) => sensors[k] > 0.5))
          landedAt = i
        landingWeight =
          landedAt < 0
            ? 0
            : clamp(
                ((i - landedAt + 5) * dt) /
                  (0.2 * Math.exp(clamp(landing[19] ?? 0, -2.2, 0.7))),
                0,
                1,
              )
        gains = initialGains.map(
          (g, k) => g + landingWeight * (landing[7 + k] - g),
        )
        if (landing.length > 19) {
          const w = landingWeight,
            twist = clamp(landing[20] * v[5], -0.85, 0.85) * w,
            arm = clamp(landing[22] * v[5], -0.8, 0.8) * w
          const bend = clamp(-landing[23] * v[2], -0.4, 0.65) * w,
            pitch = clamp(landing[24] * v[4], -0.6, 0.6) * w,
            roll = clamp(landing[25] * v[3], -0.42, 0.42) * w
          impactOffset[12] = clamp(landing[21] * v[5], -0.8, 0.8) * w
          for (const [leg, shoulder, sign] of [
            [0, 13, 1],
            [6, 18, -1],
          ]) {
            impactOffset[leg + 2] = twist
            impactOffset[leg + 3] = bend
            impactOffset[leg] = pitch - 0.46 * bend
            impactOffset[leg + 1] = roll
            impactOffset[leg + 4] = -0.33 * bend
            impactOffset[shoulder] = sign * arm
          }
        }
      }
      const [w, x, y, z] = q.subarray(3, 7),
        vertical = 1 - 2 * (x * x + y * y)
      pc =
        vertical > 0.68
          ? clamp(
              gains[0] * Math.asin(clamp(2 * (w * y - z * x), -1, 1)) +
                gains[1] * v[4],
              -0.49,
              0.49,
            )
          : 0
      rc =
        vertical > 0.68
          ? clamp(
              gains[2] *
                Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) +
                gains[3] * v[3],
              -0.26,
              0.26,
            )
          : 0
      if (gains.length > 6) {
        const obs = i === 0 ? condition.support : sensors.subarray(-9)
        const dx = obs[0] - (obs[3] + obs[6]) * 0.5,
          dy = obs[1] - (obs[4] + obs[7]) * 0.5
        const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
          c = Math.cos(yaw),
          s = Math.sin(yaw)
        const ex = c * dx + s * dy,
          ey = -s * dx + c * dy,
          vx = c * v[0] + s * v[1],
          vy = -s * v[0] + c * v[1]
        const ax = clamp(gains[6] * (ex - 0.022) + gains[7] * vx, -0.6, 0.6)
        const ay = clamp(-gains[6] * ey - gains[7] * vy, -0.35, 0.35),
          squat = clamp(gains[9] * Math.hypot(vx, vy), 0, 0.6)
        const cx = ex + 0.27 * vx,
          cy = ey + 0.27 * vy
        for (const leg of [0, 6]) {
          const step =
            clamp(
              Math.max(Math.abs(cx) - 0.1, Math.abs(cy) - 0.09) * 5,
              0,
              0.9,
            ) * Number((leg === 0 ? cy : -cy) >= 0)
          const knee = squat + step * gains[10]
          balanceOffset[leg] =
            -gains[8] * vx - 0.48 * knee - gains[11] * step * cx
          balanceOffset[leg + 1] = gains[8] * vy + gains[11] * step * cy
          balanceOffset[leg + 3] = knee
          balanceOffset[leg + 4] = ax - 0.32 * squat
          balanceOffset[leg + 5] = ay
        }
      }
    }
    while (segment + 1 < times.length - 1 && t >= times[segment + 1]) segment++
    const a = targets[segment],
      b = targets[segment + 1] ?? a
    let u =
      times.length === 1
        ? 0
        : clamp(
            (t - times[segment]) / (times[segment + 1] - times[segment]),
            0,
            1,
          )
    u = u * u * (3 - 2 * u)
    for (let j = 0; j < 24; j++) {
      let wanted = a[j] + u * (b[j] - a[j])
      if (landingPose) wanted += landingWeight * (landingPose[j] - rest[j])
      wanted += impactOffset[j]
      if (j < 12) {
        wanted += balanceOffset[j]
        const axis = j % 6
        if (axis === 0) wanted -= pc * gains[4]
        if (axis === 1) wanted -= rc * gains[5]
        if (axis === 4) wanted += pc
        if (axis === 5) wanted += rc
      }
      control[j] = clamp(wanted, ...pack.limits[j])
    }
    mj.mj_step(model, data)
    const pos = q,
      vel = v
    const [w, x, y, z] = pos.subarray(3, 7),
      height = pos[2],
      vertical = 1 - 2 * (x * x + y * y)
    if (
      !Number.isFinite(height) ||
      !Number.isFinite(vertical) ||
      Math.abs(data.time - (i + 1) * dt) > 1e-6
    ) {
      if (!capture) return { success: false, score: -10000 }
      throw Error('本组接触求解未收敛，可切换下一组测试。')
    }
    const left = sensors[pack.feet[0]] > 0.5,
      right = sensors[pack.feet[1]] > 0.5
    const foot = left || right,
      body = pack.others.some((k) => sensors[k] > 0.5)
    if (capture && i === 0)
      events[0] = Number(left) + 2 * Number(right) + 4 * Number(body)
    const ux = 2 * (x * z + w * y),
      uy = 2 * (y * z - w * x)
    const offAxis = task === 'side' ? ux : uy
    const angle = Math.atan2(
      task === 'side' ? -uy : ux * (task === 'back' ? -1 : 1),
      vertical,
    )
    if (previous !== null)
      spin += Math.atan2(Math.sin(angle - previous), Math.cos(angle - previous))
    previous = angle
    if (!foot && !body) {
      flight ??= { start: i, spin, last: spin, apex: height, inverted: false }
      flight.offSum = (flight.offSum ?? 0) + offAxis * offAxis
      flight.offMax = Math.max(flight.offMax ?? 0, offAxis * offAxis)
      flight.last = spin
      flight.apex = Math.max(flight.apex, height)
      flight.inverted ||= vertical < -0.65
    } else closeFlight(i, foot && !body)
    bodyHit ||= body
    if (body && firstBody === null) firstBody = (i + 1) * dt
    speed = Math.hypot(vel[0], vel[1], vel[2])
    const stable =
      vertical > 0.92 &&
      height > 0.64 &&
      foot &&
      !body &&
      speed < 0.42 &&
      Math.hypot(vel[3], vel[4], vel[5]) < 1.15
    if (stable) stableCount++
    else unstable = i
    if (street)
      fallenSteps =
        body &&
        height < 0.54 &&
        vertical < 0.62 &&
        speed < 0.7 &&
        Math.hypot(vel[3], vel[4], vel[5]) < 2.4
          ? fallenSteps + 1
          : 0
    const tail = Math.min(height / 0.76, 1) * clamp(vertical, 0, 1)
    maxHeight = Math.max(maxHeight, height)
    maxVertical = Math.max(maxVertical, vertical)
    maxTail = Math.max(maxTail, tail)
    tailSum += tail
    if (i >= steps - hold) {
      lastSum += tail
      if (stable) stableTail++
    }
    if (capture && ((i + 1) % interval === 0 || i === steps - 1)) {
      if (support) support.set(sensors.subarray(-9), cursor * 9)
      samples.set(pos, cursor * 31)
      events[cursor++] = Number(left) + 2 * Number(right) + 4 * Number(body)
      // Hand control to recovery once a fall has settled. Transfer both pose and velocity.
      if (
        street &&
        stopAt === null &&
        (((flip || task === 'balance') && fallenSteps * dt >= 0.16) ||
          (!flip && i - unstable >= hold))
      ) {
        observedSteps = i + 1
        break
      }
    }
  }
  closeFlight(observedSteps, false)
  const smooth = lastSum / hold + (0.45 * stableTail) / hold
  let success = unstable < observedSteps - hold,
    score
  const f = bestFlight ?? {
    rotation: 0,
    planeRms: 1,
    projection: 0,
    seconds: 0,
    apex: 0,
    inverted: false,
    feetFirst: false,
  }
  if (flip) {
    const progress = clamp(f.rotation / (2 * Math.PI), 0, 1.05),
      landing =
        Math.exp(-0.6 * Math.abs(spin - 2 * Math.PI)) * Math.max(0, smooth)
    success =
      success &&
      !bodyHit &&
      f.planeRms <= 0.55 &&
      f.projection >= 0.4 &&
      f.feetFirst &&
      f.inverted &&
      f.seconds >= 0.16 &&
      f.rotation > 1.4 * Math.PI &&
      Math.abs(spin - 2 * Math.PI) < 0.6
    score =
      6 * progress +
      1.4 * clamp(spin / (2 * Math.PI), 0, 1) +
      1.8 * landing +
      0.75 * Math.min(f.seconds, 0.85) +
      0.5 * Math.min(f.apex, 1.8) +
      0.6 * Number(f.inverted) +
      progress * (0.8 * Number(!bodyHit) + 0.5 * Number(f.feetFirst)) +
      3 * Number(success) +
      progress *
        (2.2 * f.projection +
          2 * (1 - f.planeRms) -
          2 * Math.max(0, 0.75 - f.projection))
  } else {
    if (task === 'balance') success = success && !bodyHit
    score =
      2.4 * smooth +
      (1.6 * tailSum) / steps +
      (1.5 * stableCount) / steps +
      0.7 * Number(success) -
      0.18 * clamp(speed, 0, 3)
    if (task !== 'balance')
      score += 1.7 * maxTail + 0.65 * maxHeight + 0.55 * maxVertical
  }
  let reason = 'pass'
  if (!success) {
    if (task === 'balance') reason = bodyHit ? 'fall' : 'unstable'
    else if (!flip) reason = 'rise'
    else if (bodyHit) reason = 'body'
    else if (!f.inverted || f.seconds < 0.16) reason = 'takeoff'
    else if (f.planeRms > 0.55 || f.projection < 0.4) reason = 'axis'
    else if (f.rotation <= 1.4 * Math.PI || Math.abs(spin - 2 * Math.PI) >= 0.6)
      reason = 'rotation'
    else if (!f.feetFirst) reason = 'feet'
    else reason = 'unstable'
  }
  return {
    samples: street ? samples.subarray(0, cursor * 31) : samples,
    events: street ? events.subarray(0, cursor) : events,
    support: street ? support.subarray(0, cursor * 9) : support,
    settled: unstable < observedSteps - hold,
    stableSince: unstable < observedSteps - hold ? (unstable + 1) * dt : null,
    firstBody,
    touchdown: f.touchdown ?? null,
    landingLag:
      success && flip ? Math.max(0, (unstable + 1) * dt - f.touchdown) : null,
    fast: !!(
      success &&
      flip &&
      (unstable + 1) * dt - f.touchdown <= reflexes.threshold + 1e-7
    ),
    score,
    success,
    reason,
    stableAt: success ? (unstable + 1) * dt : null,
    airDegrees: (f.rotation * 180) / Math.PI,
    totalDegrees: (spin * 180) / Math.PI,
    flight: f.seconds,
    feetFirst: f.feetFirst,
    bodyHit,
    duration: observedSteps * dt,
    sampleDt: interval * dt,
  }
}

// Continue from the exact free body and joint state when a landing needs help.
function posture(q = data.qpos) {
  const [w, x, y, z] = q.slice(3, 7)
  const forward = 2 * (x * z - w * y),
    left = 2 * (y * z + w * x)
  if (1 - 2 * (x * x + y * y) > 0.62 && q[2] > 0.53) return ['balance', 1]
  if (Math.abs(forward) >= Math.abs(left))
    return [forward < 0 ? 'prone' : 'supine', 1]
  return ['sideup', left < 0 ? -1 : 1]
}

function policies(task, mode) {
  const cfg = pack.tasks[task]
  const old = { params: cfg.params, landing: cfg.landing }
  if (mode === 'previous') return [old]
  const learned = reflexes.tasks[task]
  return mode === 'single' ? [learned[0]] : [...learned, old]
}

function segment(result, phase, start) {
  return {
    phase,
    start,
    duration: result.duration,
    samples: result.samples,
    contacts: result.events,
    support: result.support,
  }
}

function selectFlip(task, condition, bank, preferred) {
  const order = bank.map((_, i) => i)
  if (
    Number.isInteger(preferred) &&
    preferred >= 0 &&
    preferred < order.length
  ) {
    order.splice(preferred, 1)
    order.unshift(preferred)
  }
  let clean = 0
  for (const [attempt, i] of order.entries()) {
    const p = bank[i]
    const result = trial(task, p.params, condition, false, p.landing)
    clean += Number(result.success)
    if (result.fast)
      return {
        pick: i,
        attempts: attempt + 1,
        clean: true,
        lag: result.landingLag,
        touchdown: result.touchdown,
      }
  }
  return { pick: -1, attempts: order.length, clean: clean > 0, lag: null }
}

function streetMotion(task, sequence, fixed, mode, check) {
  const bank = policies(task, mode)
  const prepared = reflexes.launch[task]
  const count = fixed ? 1 : Math.min(4, prepared.length)
  for (let i = 0; i < count; i++) {
    const condition = fixed ?? prepared[(sequence + i) % prepared.length]
    const selection = selectFlip(task, condition, bank, condition.choice)
    if (check) return selection
    if (selection.pick < 0) continue
    const p = bank[selection.pick]
    const result = trial(task, p.params, condition, true, p.landing, true)
    if (result.fast)
      return {
        parts: [segment(result, 'performing', 0)],
        joints: pack.joints,
        passed: true,
        settled: true,
        lag: result.landingLag,
        launchSeed: condition.seed,
      }
  }
  return {
    declined: true,
    parts: [],
    joints: pack.joints,
    passed: false,
    settled: false,
  }
}

function snapshot(friction, sideSign) {
  return {
    friction,
    sideSign,
    state: [0, ...data.qpos, ...data.qvel],
    support: Array.from(data.sensordata.subarray(-9)),
    bodyContact: pack.others.some((k) => data.sensordata[k] > 0.5),
  }
}

function chooseReflex(task, start, mode) {
  const keys =
    task === 'balance' || mode === 'previous'
      ? [task]
      : [...new Set([task, 'supine', 'prone', 'sideup'])]
  let best = -Infinity,
    pick
  for (const key of keys) {
    const bank = policies(key, mode)
    for (const candidate of bank) {
      const r = trial(key, candidate.params, start, false)
      const value = r.settled
        ? 1000 + (key === 'balance' && !r.bodyHit ? 30 : 0) - r.stableSince
        : r.score
      if (!pick || value > best) {
        best = value
        pick = {
          key,
          candidate,
          stable: r.settled ? r.stableSince : Infinity,
          avoided: r.settled && !r.bodyHit,
        }
      }
      if (
        r.settled &&
        (key !== 'balance' || !r.bodyHit) &&
        r.stableSince <= (key === 'balance' ? 0.3 : 1.72)
      )
        return pick
    }
    if (best >= 1000) break
  }
  return pick
}

// Probe short physical transitions when a single recovery would be slow. Both phases use
// the exact joint and free-body velocities at the handover, including a rolling fall.
function planHandover(phase, start, direct) {
  if ((phase === 'balance' && direct.avoided) || direct.stable <= 1.85)
    return direct
  let best = direct,
    bestTime = direct.stable
  const leads = [{ key: direct.key, candidate: direct.candidate }]
  for (const key of phase === 'balance'
    ? ['prone', 'supine']
    : ['sideup', 'supine', 'prone']) {
    const candidate = reflexes.tasks[key][0]
    if (!leads.some((p) => p.candidate === candidate))
      leads.push({ key, candidate })
  }
  for (const lead of leads) {
    for (const duration of [0.32, 0.64, 0.96]) {
      const prefix = trial(
        lead.key,
        lead.candidate.params,
        start,
        false,
        undefined,
        false,
        duration,
      )
      if (prefix.score === -10000) continue
      const [post, sign] = posture()
      if (post === 'balance' && data.qpos[2] > 0.65 && !prefix.bodyHit) continue
      const mid = snapshot(start.friction, sign)
      const following = [...new Set([post, 'supine', 'prone'])]
      for (const key of following) {
        for (const candidate of reflexes.tasks[key].slice(0, 2)) {
          const r = trial(key, candidate.params, mid, false)
          const time = duration + r.stableSince
          if (r.settled && time < bestTime - 0.016) {
            bestTime = time
            best = {
              ...lead,
              limit: duration,
              next: { key, candidate, stable: r.stableSince },
            }
            if (time <= 1.7) return best
          }
        }
      }
    }
  }
  return best
}

function automaticRecovery(
  condition,
  mode = 'bank',
  check = false,
  fromFloor = false,
) {
  let start = condition,
    phase = 'balance',
    elapsed = 0,
    firstBody =
      condition.contactBeforeEnd ??
      (condition.bodyContact || fromFloor ? 0 : null),
    stable = null,
    planned = null
  if (fromFloor || (condition.bodyContact && mode !== 'previous')) {
    const [key, sideSign] = posture(condition.state.slice(1, 32))
    phase = key
    start = { ...condition, sideSign }
  }
  const parts = [],
    phases = []
  for (let attempt = 0; attempt < 6; attempt++) {
    let control = planned ?? chooseReflex(phase, start, mode)
    if (!planned && mode !== 'previous' && attempt < 4)
      control = planHandover(phase, start, control)
    planned = control.next ?? null
    const chosen = control.key
    // Run the selected successful phase through its sustained support window. A prefix
    // with an explicit handover always runs to its measured boundary.
    const end =
      control.limit ??
      (mode !== 'previous' && Number.isFinite(control.stable)
        ? Math.ceil((control.stable + 0.404) / 0.02) * 0.02
        : null)
    const r = trial(
      chosen,
      control.candidate.params,
      start,
      true,
      undefined,
      true,
      end,
    )
    const label = phase === 'balance' ? 'balancing' : 'recovering'
    phases.push(chosen)
    if (!check) parts.push(segment(r, label, elapsed))
    if (firstBody === null && r.firstBody !== null)
      firstBody = elapsed + r.firstBody
    if (!planned && r.settled) {
      stable = elapsed + r.stableSince
      break
    }
    elapsed += r.duration
    const [key, sideSign] = posture()
    phase = key
    start = snapshot(condition.friction, sideSign)
    if (mode === 'previous' && attempt === 4) break
  }
  return {
    parts,
    phases,
    joints: pack.joints,
    passed: stable !== null,
    settled: stable !== null,
    stableAt: stable,
    fell: firstBody !== null,
    firstBody,
    recoveryTime:
      stable !== null && firstBody !== null
        ? Math.max(0, stable - firstBody)
        : null,
  }
}

function collide(spec) {
  mj.mj_resetData(model, data)
  const q = data.qpos,
    v = data.qvel,
    friction = 0.82
  for (let i = 0; i < model.geom_friction.length; i += 3)
    model.geom_friction[i] = friction
  q.set([0, 0, spec.height, ...spec.orientation])
  q.set(
    pack.joints.map((k) => spec.joints[k]),
    7,
  )
  v.set([...spec.velocity, ...spec.angular])
  v.set(
    pack.joints.map((k) => spec.jointRates[k] ?? 0),
    6,
  )
  data.ctrl.set(q.subarray(7))
  mj.mj_forward(model, data)
  const frames = [],
    support = [],
    contacts = []
  function sample() {
    frames.push(...data.qpos)
    support.push(...data.sensordata.subarray(-9))
    contacts.push(
      Number(data.sensordata[pack.feet[0]] > 0.5) +
        2 * Number(data.sensordata[pack.feet[1]] > 0.5) +
        4 * Number(pack.others.some((k) => data.sensordata[k] > 0.5)),
    )
  }
  sample()
  const hand = Math.sin(spec.azimuth) > 0 ? 'R' : 'L'
  const id =
    reflexes.bodies[
      {
        pelvis: 'LINK_BASE',
        torso: 'LINK_TORSO_YAW',
        shoulder: 'LINK_SHOULDER_ROLL_' + hand,
        thigh: 'LINK_KNEE_PITCH_' + hand,
      }[spec.site]
    ]
  let touched = pack.others.some((k) => data.sensordata[k] > 0.5) ? 0 : null
  const limit = spec.twice ? 50 : 10
  for (let i = 0; i < limit; i++) {
    const active = i < 10 || i >= 40
    data.xfrc_applied.fill(0)
    if (active) {
      const angle = spec.azimuth + (i >= 40 ? 0.5 : 0)
      const amplitude = (spec.impulse * (i >= 40 ? 0.65 : 1)) / 0.04
      const fx = amplitude * Math.cos(angle),
        fy = amplitude * Math.sin(angle)
      const pos = data.xpos,
        com = data.xipos
      const dx = pos[id * 3] - com[id * 3],
        dy = pos[id * 3 + 1] - com[id * 3 + 1],
        dz = pos[id * 3 + 2] + 0.08 - com[id * 3 + 2]
      data.xfrc_applied.set(
        [fx, fy, 0, -dz * fy, dz * fx, dx * fy - dy * fx],
        id * 6,
      )
    }
    mj.mj_step(model, data)
    if (touched === null && pack.others.some((k) => data.sensordata[k] > 0.5))
      touched = (i + 1) * pack.dt
    if ((i + 1) % 5 === 0) sample()
  }
  data.xfrc_applied.fill(0)
  const prefix = {
    phase: 'balancing',
    start: 0,
    duration: limit * pack.dt,
    samples: Float32Array.from(frames),
    contacts: Uint8Array.from(contacts),
    support: Float32Array.from(support),
  }
  const start = snapshot(friction, 1)
  start.contactBeforeEnd = touched === null ? null : touched - prefix.duration
  const result = automaticRecovery(start)
  for (const part of result.parts) part.start += prefix.duration
  result.parts.unshift(prefix)
  return result
}

self.onmessage = async ({ data: message }) => {
  const token = ++job
  if (message.type === 'cancel') return
  try {
    loading ??= boot()
    await loading
    if (token !== job) return
    if (message.type === 'init') {
      self.postMessage({
        type: 'ready',
        revision: pack.revision,
        reflexRevision: reflexes.revision,
      })
      return
    }
    if (
      message.type === 'perform' ||
      message.type === 'flip_check' ||
      message.type === 'reflex' ||
      message.type === 'impact_check' ||
      message.type === 'floor_check' ||
      message.type === 'collision'
    ) {
      const check = message.type.endsWith('_check')
      const flip = message.type === 'perform' || message.type === 'flip_check'
      if (flip && !['front', 'side', 'back'].includes(message.task))
        throw Error('未知临时动作')
      const outcome = flip
        ? streetMotion(
            message.task,
            message.sequence ?? 0,
            message.condition,
            message.mode,
            check,
          )
        : message.type === 'collision'
          ? collide(message.collision)
          : automaticRecovery(
              message.condition,
              message.mode,
              check,
              message.type === 'floor_check',
            )
      const parts = outcome.parts ?? []
      self.postMessage(
        {
          type: check ? 'checked' : 'motion',
          requestId: message.requestId,
          ...outcome,
        },
        parts.flatMap((p) => [
          p.samples.buffer,
          p.contacts.buffer,
          p.support.buffer,
        ]),
      )
      return
    }
    const cfg = pack.tasks[message.task]
    if (!cfg) throw Error('未知动作')
    const p = message.params ?? cfg.params
    if (p.length !== cfg.params.length || !p.every(Number.isFinite))
      throw Error('策略参数无效')
    if (
      message.landing != null &&
      (![19, 26].includes(message.landing.length) ||
        !message.landing.every(Number.isFinite))
    )
      throw Error('落地策略参数无效')
    const result = trial(
      message.task,
      p,
      cfg.test[message.index],
      true,
      message.landing,
    )
    self.postMessage(
      {
        type: 'trial',
        requestId: message.requestId,
        task: message.task,
        index: message.index,
        ...result,
      },
      [result.samples.buffer, result.events.buffer],
    )
  } catch (e) {
    if (token === job)
      self.postMessage({
        type: 'error',
        requestId: message.requestId,
        message: String(e),
      })
  }
}
