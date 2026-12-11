// Fixed focal length and light from the real street for repeatable face comparisons.
window.facePortrait = async ({ id, angle }) => {
  const actor = f.perception.actors.find((a) => a.id === id)
  const camera = testMainCamera.clone(),
    scene = testScene
  const [x, north, height] = actor.position
  const where = camera.position.clone().set(x, height + 1.6, -north)
  const center = where.clone(),
    candidate = where.clone(),
    matrix = camera.matrix.clone()
  let nearest = Infinity, profile
  scene.traverse((m) => {
    if (
      !m.isInstancedMesh ||
      !(
        m.userData.walkerFace ||
        ['Street pedestrians', 'Braided pedestrians'].includes(m.name)
      )
    )
      return
    for (let i = 0; i < m.count; i++) {
      m.getMatrixAt(i, matrix)
      candidate.setFromMatrixPosition(matrix)
      const distance = candidate.distanceToSquared(where)
      if (distance < nearest) {
        nearest = distance
        center.copy(candidate)
        profile = m.userData.walkerFace
      }
    }
  })
  if (nearest > 0.2) throw Error('Missing face for ' + id)
  const direction = actor.yaw + angle
  camera.position
    .copy(center)
    .add(
      camera.position
        .clone()
        .set(0.85 * Math.cos(direction), 0.019, -0.85 * Math.sin(direction)),
    )
  camera.near = 0.023
  camera.fov = 23
  camera.updateProjectionMatrix()
  camera.lookAt(center)
  camera.updateMatrixWorld()
  // The production crowd chooses its detail level from the actual two cameras.
  const original = testMainCamera.position.clone()
  try {
    testMainCamera.position.copy(camera.position)
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    )
    if (profile) {
      const near = scene.getObjectByName('Pedestrian face ' + profile + ' near')
      let present = false
      for (let i = 0; i < near.count; i++) {
        near.getMatrixAt(i, matrix)
        if (candidate.setFromMatrixPosition(matrix).distanceToSquared(center) < .001)
          present = true
      }
      if (!present) throw Error('Close camera still sees the far model for ' + id)
    }
    testDraw(scene, camera)
    const canvas = testRenderer.domElement,
      out = document.createElement('canvas')
    out.width = out.height = 384
    out
      .getContext('2d')
      .drawImage(
        canvas,
        (canvas.width - canvas.height) / 2,
        0,
        canvas.height,
        canvas.height,
        0,
        0,
        384,
        384,
      )
    return out.toDataURL('image/png').split(',')[1]
  } finally {
    testMainCamera.position.copy(original)
  }
}

window.streetPortrait = (view) => {
  const scene = testScene,
    camera = testMainCamera.clone(),
    renderer = testRenderer
  const elder = view === 'grip' || view === 'elder'
  const actor = f.perception.actors.find(
    (a) => a.id === (elder ? 'P-0' : 'P-6'),
  )
  const [x, north, height] = actor.position
  const base = camera.position.clone().set(x, height, -north)
  const front = base.clone().set(Math.cos(actor.yaw), 0, -Math.sin(actor.yaw))
  const side = base.clone().set(Math.sin(actor.yaw), 0, Math.cos(actor.yaw))
  const aim = base.clone(),
    eye = base.clone()
  const size = elder ? 0.927 : 0.942 + ((6 * 7) % 11) * 0.008
  const views = {
    face: [1.47, 1.68, 0.56, 1.53],
    braid: [-1.02, 1.68, 0.92, 1.51],
    clothes: [2.75, 1.17, 0.96, 0.91],
    elder: [2.6, 1.2, 1.15, 0.88],
    hand: [0.46, 1.03, 0.51, 0.9],
    grip: [0.65, 1.12, 0.65, 0.93],
  }
  const [forward, y, lateral, target] = views[view]
  aim.y += target * size
  eye.addScaledVector(front, forward).addScaledVector(side, lateral)
  eye.y += y * size
  if (view === 'hand' || view === 'grip') {
    const mesh = scene.getObjectByName(
      view === 'grip' ? 'Leash grips' : 'Right relaxed hands',
    )
    if (mesh) {
      const matrix = mesh.matrix.clone(),
        point = base.clone(),
        best = base.clone()
      let nearest = Infinity
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix)
        point.set(0, -0.078, -0.014).applyMatrix4(matrix)
        const distance = point.distanceToSquared(aim)
        if (distance < nearest) {
          nearest = distance
          best.copy(point)
        }
      }
      if (nearest > 0.18) throw Error('Hand does not follow its walker')
      aim.copy(best)
      eye.copy(aim).addScaledVector(front, 0.21).addScaledVector(side, 0.48)
      eye.y += 0.047
    }
  }
  camera.near = 0.025
  camera.fov =
    view === 'hand' || view === 'grip'
      ? 31
      : view === 'clothes' || view === 'elder'
        ? 41
        : 23
  camera.updateProjectionMatrix()
  camera.position.copy(eye)
  camera.lookAt(aim)
  camera.updateMatrixWorld()
  testDraw(scene, camera)
  const out = document.createElement('canvas')
  out.width = out.height = 420
  const canvas = renderer.domElement,
    h = canvas.height
  out
    .getContext('2d')
    .drawImage(canvas, (canvas.width - h) / 2, 0, h, h, 0, 0, 420, 420)
  return out.toDataURL('image/png').split(',')[1]
}
