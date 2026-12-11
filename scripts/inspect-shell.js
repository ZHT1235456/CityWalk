// Observe the real Three.js scene only in the automated rendering test.
window.__THREE_DEVTOOLS__ = new EventTarget()
window.__THREE_DEVTOOLS__.addEventListener('observe', ({ detail }) => {
  if (!detail.isWebGLRenderer) return
  const draw = detail.render.bind(detail)
  detail.render = (scene, camera) => {
    if (camera.name === 'Head surface range') {
      window.surfacePasses = (window.surfacePasses || 0) + 1
      window.testSurfaceCamera = camera
      return draw(window.depthTargetScene?.(camera) ?? scene, camera)
    }
    if (camera.name === 'Robot head camera') {
      window.testHeadCamera = camera
      const eye = document.querySelector('.eye-view')
      if (eye?.width) {
        const viewport = detail.getCurrentViewport({ copy: v => v.clone() })
        window.testHeadScale = viewport.z / eye.width
      }
      window.headPasses = (window.headPasses || 0) + 1
      return draw(scene, camera)
    }
    const chest = scene.getObjectByName('LINK_TORSO_YAW')
    if (chest) {
      window.testScene = scene
      window.testRenderer = detail
      window.testDraw = draw
      window.testMainCamera = camera
      window.testChest = chest
      window.testRobot = scene.getObjectByName('Walking robot')
      if (window.facadeProbe) {
        const test = window.facadeProbe
        const view = camera.clone()
        view.position.set(...test.eye)
        view.position.x += test.shift * test.dx
        view.position.z += test.shift * test.dz
        view.lookAt(
          test.focus[0] + test.shift * test.dx,
          test.focus[1],
          test.focus[2] + test.shift * test.dz,
        )
        view.updateMatrixWorld()
        return draw(scene, view)
      }
      if (window.testView) {
        scene.updateMatrixWorld(true)
        const portrait = camera.clone()
        const pivot = chest.localToWorld(
          camera.position.clone().set(0, 0, 0.16),
        )
        const front = chest
          .localToWorld(camera.position.clone().set(1, 0, 0))
          .sub(chest.localToWorld(camera.position.clone().set(0, 0, 0)))
        front.y = 0
        front.normalize()
        const turning = window.testView === 'turn'
        if (turning) {
          const [p, q] = window.f.navigation.globalRoute
          front.set(q[0] - p[0], 0, p[1] - q[1]).normalize()
        }
        const side = front.clone().set(-front.z, 0, front.x)
        const face = window.testView === 'front'
        if (face) pivot.y += 0.04
        else pivot.y -= 0.39
        portrait.position
          .copy(pivot)
          .addScaledVector(front, face ? 1.34 : turning ? 3.0 : 0.7)
          .addScaledVector(side, face ? 0.24 : turning ? -1.85 : 3.48)
        portrait.position.y += face ? 0.15 : 0.4
        portrait.lookAt(pivot)
        portrait.updateMatrixWorld()
        return draw(scene, portrait)
      }
    }
    return draw(scene, camera)
  }
})

window.inspectChest = () => {
  const chest = window.testChest,
    robot = window.testRobot
  chest.updateWorldMatrix(true, true)
  const liner = chest.getObjectByName('Chest inner liner')
  const edges = new Map(),
    ix = liner.geometry.index.array
  for (let i = 0; i < ix.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const a = ix[i + j],
        b = ix[i + ((j + 1) % 3)],
        key = Math.min(a, b) + ',' + Math.max(a, b)
      edges.set(key, (edges.get(key) || 0) + 1)
    }
  const native = []
  robot.traverse((o) => {
    if (o.isMesh && /_surface_\d+$/.test(o.name)) native.push(o)
  })
  const sources = [
    ...chest.getObjectByName('LINK_TORSO_YAW visuals').children,
    liner,
    ...chest.getObjectByName('Speaker grille').parent.children,
  ]
  const meshes = sources.map((mesh) => {
    const m = chest.matrixWorld.clone().invert().multiply(mesh.matrixWorld)
    const p = mesh.geometry.attributes.position.clone().applyMatrix4(m)
    return {
      p,
      indices: mesh.geometry.index?.array,
      length: mesh.geometry.index?.count ?? p.count,
      original: native.includes(mesh),
    }
  })
  const views = [
    [0, 0],
    [-0.41, 0.12],
    [0.41, 0.12],
    [0, -0.18],
  ]
  const cover = [],
    before = []
  for (const [az, el] of views) {
    const projectY = (x, y) => y - (x - 0.09) * Math.tan(az)
    const projectZ = (x, z) => z - (x - 0.09) * Math.tan(el)
    const mask = new Uint8Array(81),
      orig = new Uint8Array(81)
    for (const { p, indices, length, original } of meshes) {
      for (let i = 0; i < length; i += 3) {
        const a = indices ? indices[i] : i,
          b = indices ? indices[i + 1] : i + 1,
          c = indices ? indices[i + 2] : i + 2
        const ax = p.getX(a),
          bx = p.getX(b),
          cx = p.getX(c)
        if (Math.max(ax, bx, cx) <= 0.042) continue
        const ay = projectY(ax, p.getY(a)),
          az = projectZ(ax, p.getZ(a))
        const by = projectY(bx, p.getY(b)) - ay,
          bz = projectZ(bx, p.getZ(b)) - az
        const cy = projectY(cx, p.getY(c)) - ay,
          cz = projectZ(cx, p.getZ(c)) - az
        const den = by * cz - bz * cy
        if (den <= 1e-11) continue
        for (let row = 0; row < 9; row++) {
          const z = 0.089 + row * 0.018 - az
          if (z < Math.min(0, bz, cz) - 1e-9 || z > Math.max(0, bz, cz) + 1e-9)
            continue
          for (let col = 0; col < 9; col++) {
            const y = (col - 4) * 0.014 - ay,
              u = (y * cz - z * cy) / den,
              v = (by * z - bz * y) / den,
              k = row * 9 + col
            if (
              u >= -1e-7 &&
              v >= -1e-7 &&
              u + v <= 1.0000001 &&
              ax + (bx - ax) * u + (cx - ax) * v > 0.042
            ) {
              mask[k] = 1
              if (original) orig[k] = 1
            }
          }
        }
      }
    }
    cover.push(mask.reduce((a, b) => a + b, 0))
    before.push(orig.reduce((a, b) => a + b, 0))
  }
  return {
    openEdges: [...edges.values()].filter((n) => n !== 2).length,
    covered: cover[0],
    cover,
    before,
    nativeLinks: new Set(native.map((m) => m.parent)).size,
    nativeTriangles: native.reduce(
      (s, m) =>
        s +
        (m.geometry.index?.count ?? m.geometry.attributes.position.count) / 3,
      0,
    ),
  }
}

window.inspectPose = () => {
  const robot = window.testRobot,
    f = window.f.robot
  robot.updateWorldMatrix(true, true)
  let maxReach = 0,
    maxHeight = 0,
    shoeRadius = 0
  const bottoms = {}
  robot.traverse((mesh) => {
    if (!mesh.isMesh) return
    const shoe = mesh.name.match(/^LINK_ANKLE_ROLL_([LR])_surface_/)
    const p = mesh.geometry.attributes.position,
      mat = mesh.matrixWorld
    const local = shoe
      ? robot
          .getObjectByName('LINK_FOOT_' + shoe[1])
          .matrixWorld.clone()
          .invert()
          .multiply(mat)
      : null
    const v = robot.position.clone()
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(mat)
      maxReach = Math.max(
        maxReach,
        Math.hypot(v.x - f.trackingPosition[0], -v.z - f.trackingPosition[1]),
      )
      maxHeight = Math.max(maxHeight, v.y - f.position[2])
      if (local) {
        if (!bottoms[shoe[1]] || v.y < bottoms[shoe[1]][2])
          bottoms[shoe[1]] = [v.x, -v.z, v.y]
        shoeRadius = Math.max(
          shoeRadius,
          v.fromBufferAttribute(p, i).applyMatrix4(local).length(),
        )
      }
    }
  })
  return { maxReach, maxHeight, shoeRadius, bottoms }
}

window.inspectFacades = () => {
  let mesh
  window.testScene.traverse((o) => {
    if (o.geometry?.attributes.facadeInfo) mesh = o
  })
  const matrix = mesh.matrix.clone(),
    groups = new Map(),
    robot = window.testRobot.position
  let overlapPairs = 0,
    overlapArea = 0,
    nearest = Infinity,
    wall
  for (let i = 0; i < mesh.count; ++i) {
    mesh.getMatrixAt(i, matrix)
    const m = matrix.elements,
      w = Math.hypot(m[0], m[2]),
      h = m[5]
    let dx = m[0] / w,
      dz = m[2] / w
    if (dx < -1e-7 || (Math.abs(dx) < 1e-7 && dz > 0)) {
      dx = -dx
      dz = -dz
    }
    const [x, y, z] = m.slice(12, 15),
      along = x * dx + z * dz,
      norm = x * dz - z * dx
    const key = [
      Math.round(dx * 10000),
      Math.round(dz * 10000),
      Math.round(norm * 30),
    ].join(',')
    const r = [along - w / 2, along + w / 2, y - h / 2, y + h / 2],
      group = groups.get(key) || []
    for (const b of group) {
      const du = Math.min(r[1], b[1]) - Math.max(r[0], b[0]),
        dv = Math.min(r[3], b[3]) - Math.max(r[2], b[2])
      if (du > 0.005 && dv > 0.005) {
        ++overlapPairs
        overlapArea += du * dv
      }
    }
    group.push(r)
    groups.set(key, group)
    const dist = Math.hypot(x - robot.x, z - robot.z)
    if (w > 30 && h > 16 && dist < nearest) {
      nearest = dist
      const side = (robot.x - x) * dz - (robot.z - z) * dx >= 0 ? 1 : -1
      wall = {
        focus: [x, y + h * 0.12, z],
        dx,
        dz,
        nx: side * dz,
        nz: -side * dx,
      }
    }
  }
  return {
    instances: mesh.count,
    overlapPairs,
    overlapArea,
    removed: mesh.userData.sharedArea || 0,
    wall,
  }
}
window.inspectCargo = () => {
  const t = window.f.errand
  const item = window.testScene.getObjectByName(
    t.kind === 'parcel' ? 'Parcel' : 'Grocery bag',
  )
  const hand = window.testScene.getObjectByName('LINK_ELBOW_YAW_' + t.hand)
  const grip = hand.localToWorld(
    hand.position.clone().set(0.016, t.hand === 'L' ? -0.014 : 0.014, -0.079),
  )
  const pos = item.getWorldPosition(grip.clone())
  const tray = window.testScene.getObjectByName('Pickup tray')
  const dock = tray.getWorldPosition(grip.clone())
  dock.y += t.kind === 'groceries' ? 0.22 : 0.128
  return {
    visible: item.visible && item.parent.visible,
    hand: pos.distanceTo(grip),
    dock: pos.distanceTo(dock),
    gripToTray: grip.distanceTo(dock),
  }
}

window.eyeSample = () => {
  const eye = document.querySelector('.eye-view')
  const cam = window.testHeadCamera
  if (!eye || !cam) return null
  const small = document.createElement('canvas')
  small.width = 40
  small.height = 23
  const ctx = small.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(eye, 0, 0, 40, 23)
  const data = ctx.getImageData(0, 0, 40, 23).data
  const colors = new Set()
  let hash = 5381,
    bright = 0
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = data.subarray(i, i + 3)
    colors.add((r >> 4) * 256 + (g >> 4) * 16 + (b >> 4))
    bright += r + g + b
    hash = (Math.imul(hash, 33) ^ ((r << 16) + (g << 8) + b)) >>> 0
  }
  const head = cam.parent
  const position = cam.getWorldPosition(cam.position.clone())
  const aim = cam.getWorldDirection(cam.position.clone())
  const front = head
    .localToWorld(cam.position.clone().set(1, 0, 0))
    .sub(head.getWorldPosition(cam.position.clone()))
    .normalize()
  return {
    hash,
    colors: colors.size,
    average: bright / (40 * 23 * 3),
    width: eye.width,
    height: eye.height,
    mount: head.name,
    local: cam.position.toArray(),
    position: position.toArray(),
    forward: aim.dot(front),
  }
}
