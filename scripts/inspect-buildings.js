// Reverse each complete instance (matrix, colour and facade attributes
// together) or each roof triangle. Applying this twice restores the buffers.
function reverseBuildingPrimitives(mesh) {
  const swapRows = (attribute, count, stride) => {
    const data = attribute.array
    for (let a = 0, b = count - 1; a < b; a++, b--)
      for (let k = 0; k < stride; k++) {
        const left = a * stride + k,
          right = b * stride + k
        const value = data[left]
        data[left] = data[right]
        data[right] = value
      }
    attribute.needsUpdate = true
  }
  if (mesh.isInstancedMesh) {
    const attributes = [
      mesh.instanceMatrix,
      mesh.instanceColor,
      ...Object.values(mesh.geometry.attributes).filter(
        (a) => a.isInstancedBufferAttribute,
      ),
    ]
    for (const attr of attributes)
      if (attr) swapRows(attr, mesh.count, attr.itemSize)
  } else if (mesh.geometry.index) {
    const index=mesh.geometry.index
    swapRows(index, index.count / 3, 3)
  } else {
    for (const attr of Object.values(mesh.geometry.attributes))
      swapRows(attr, attr.count / 3, attr.itemSize * 3)
  }
}

// Render the shipped meshes and shaders at the actual follow/head poses. Keep
// the environment and lights, isolate buildings, and restore the live renderer.
window.sampleBuildings = (mode) => {
  const scene = window.testScene,
    renderer = window.testRenderer
  const source = mode === 'head' ? window.testHeadCamera : window.testMainCamera
  const camera = source.clone()
  source.updateWorldMatrix(true, false)
  source.matrixWorld.decompose(camera.position, camera.quaternion, camera.scale)
  const head = mode === 'head',
    width = head ? 288 : 800,
    height = head ? 162 : 450
  const group = scene.getObjectByName('Building facades').parent
  const meshes=[]
  group.traverse(o=>{ if(o.isMesh) meshes.push(o) })
  if (mode === 'shopfront') {
    const shops = group.getObjectByName('Street-level shopfronts')
    const local = (x,y,z) => shops.localToWorld(camera.position.clone().set(x,y,z))
    const focus = local(35,3.3,0)
    camera.position.copy(local(15,4.4,13))
    camera.lookAt(focus)
  }
  if (mode === 'apartment' || mode === 'roof') {
    const balconies = mode === 'apartment'
    const fixtures = group.getObjectByName(balconies ? 'Apartment balconies' : 'Roof collectors')
    const matrix = camera.matrix.clone(), point = camera.position.clone()
    let closest = Infinity, selected = 0
    for (let i = 0; i < fixtures.count; i++) {
      fixtures.getMatrixAt(i, matrix)
      point.setFromMatrixPosition(matrix)
      const distance = point.distanceTo(source.position)
      if (distance < closest) { closest = distance; selected = i }
    }
    fixtures.getMatrixAt(selected, matrix)
    const focus = point.setFromMatrixPosition(matrix)
    const out = point.clone().setFromMatrixColumn(matrix, 2).normalize()
    const side = point.clone().setFromMatrixColumn(matrix, 0).normalize()
    camera.position.copy(focus).addScaledVector(out, balconies ? 19 : 23).addScaledVector(side, 9)
    camera.position.y += balconies ? 4.8 : 16.8
    camera.lookAt(focus)
  }
  if (mode === 'oblique' || mode === 'skyline') {
    const wall = window.inspectFacades().wall
    const d = mode === 'oblique' ? 70 : 650
    const [x, y, z] = wall.focus
    camera.position.set(
      x + (wall.nx + 0.85 * wall.dx) * d,
      y + d * 0.24,
      z + (wall.nz + 0.85 * wall.dz) * d,
    )
    camera.lookAt(x, y, z)
  }
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
  const gl = renderer.getContext()
  const shadow = renderer.shadowMap.autoUpdate
  const visibility = scene.children.map((o) => o.visible)
  const orders = meshes.map((o) => o.renderOrder)
  const vec = renderer.getViewport({
    copy(v) {
      return v.clone()
    },
  })
  const scale = renderer.getPixelRatio()
  const sampleScale = head ? window.testHeadScale : 1
  const renderWidth = Math.round(width * sampleScale)
  const renderHeight = Math.round(height * sampleScale)
  const inset = document.createElement('canvas')
  inset.width = width
  inset.height = height
  const resolve = inset.getContext('2d', {
    alpha: false,
    willReadFrequently: true,
  })
  resolve.imageSmoothingQuality = 'high'
  const pixels = () => {
    window.testDraw(scene, camera)
    if (renderWidth !== width || renderHeight !== height) {
      const canvas = renderer.domElement
      resolve.drawImage(
        canvas,
        0,
        canvas.height - renderHeight,
        renderWidth,
        renderHeight,
        0,
        0,
        width,
        height,
      )
      return resolve.getImageData(0, 0, width, height).data
    }
    const p = new Uint8Array(width * height * 4)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, p)
    return p
  }
  try {
    scene.children.forEach((o) => {
      o.visible = o === group || o.isLight === true
    })
    renderer.shadowMap.autoUpdate = false
    renderer.setViewport(0, 0, renderWidth / scale, renderHeight / scale)
    group.visible = false
    const bg = pixels().slice(0, 3)
    group.visible = true
    const center = pixels()
    meshes.forEach((o, i) => {
      o.renderOrder = -i - 1
    })
    meshes.forEach(reverseBuildingPrimitives)
    let reversed
    try {
      reversed = pixels()
    } finally {
      meshes.forEach(reverseBuildingPrimitives)
      meshes.forEach((o, i) => {
        o.renderOrder = orders[i]
      })
    }
    const shift = (dx) => {
      camera.setViewOffset(width, height, dx, dx * 0.33, width, height)
      return pixels()
    }
    const left = shift(-0.4),
      right = shift(0.4)
    let surface = 0,
      orderPixels = 0,
      shimmerPixels = 0,
      residual = 0
    for (let i = 0; i < center.length; i += 4) {
      if ([0, 1, 2].every((k) => Math.abs(center[i + k] - bg[k]) < 3)) continue
      surface++
      let order = 0,
        curve = 0
      for (let k = 0; k < 3; k++) {
        order = Math.max(order, Math.abs(center[i + k] - reversed[i + k]))
        curve += Math.abs(center[i + k] - (left[i + k] + right[i + k]) / 2) / 3
      }
      if (order > 8) orderPixels++
      if (curve > 10) shimmerPixels++
      residual += curve
    }
    return {
      surface,
      orderPixels,
      shimmerPixels,
      residual: residual / surface,
      near: camera.near,
      sampleScale,
      depthBits: gl.getParameter(gl.DEPTH_BITS),
    }
  } finally {
    renderer.setViewport(vec)
    renderer.shadowMap.autoUpdate = shadow
    scene.children.forEach((o, i) => {
      o.visible = visibility[i]
    })
    meshes.forEach((o, i) => {
      o.renderOrder = orders[i]
    })
  }
}
