import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

// The inner wall stays behind the manufacturer's vent openings. Each ring shares
// its vertices with both neighbours so the insert is a closed solid.
function innerChest() {
  const rings = [
    [0.081, 0.062, 0.064],
    [0.094, 0.069, 0.076],
    [0.149, 0.075, 0.078],
    [0.194, 0.074, 0.077],
    [0.223, 0.063, 0.073],
    [0.239, 0.055, 0.067],
  ]
  const points: number[] = [],
    indices: number[] = []
  const count = 32,
    back = 0.005
  for (const [j, [z, front, width]] of rings.entries()) {
    for (let i = 0; i < count; i++) {
      const angle = (2 * Math.PI * i) / count
      points.push(
        (front + back) / 2 + ((front - back) / 2) * Math.cos(angle),
        width * Math.sin(angle),
        z,
      )
      if (j + 1 < rings.length) {
        const a = j * count + i,
          b = j * count + ((i + 1) % count)
        indices.push(a, b, a + count, b, b + count, a + count)
      }
    }
  }
  for (const top of [false, true]) {
    const j = top ? rings.length - 1 : 0,
      c = points.length / 3
    points.push((back + rings[j][1]) / 2, 0, rings[j][0])
    for (let i = 0; i < count; i++) {
      const a = j * count + i,
        b = j * count + ((i + 1) % count)
      indices.push(c, top ? a : b, top ? b : a)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

function fitSpeaker(torso: T.Object3D) {
  const dark = new T.MeshStandardMaterial({ color: '#393e40', roughness: 0.81 })
  const backing = new T.Mesh(innerChest(), dark)
  backing.name = 'Chest inner liner'
  torso.add(backing)

  // This opening belongs to the upper-chest loudspeaker. Cover it from the
  // inside, following the inclination of the original flange on the CAD mesh.
  const inset = new T.Group()
  inset.position.set(0.0951, -0.0001, 0.1816)
  const up = new T.Vector3(-0.17, 0, 1).normalize()
  const across = new T.Vector3(0, 1, 0)
  inset.quaternion.setFromRotationMatrix(
    new T.Matrix4().makeBasis(across, up, across.clone().cross(up)),
  )
  torso.add(inset)
  const diaphragm = new T.Mesh(
    new T.CylinderGeometry(0.031, 0.031, 0.0015, 64).rotateX(Math.PI / 2),
    dark,
  )
  diaphragm.position.z = -0.00135
  inset.add(diaphragm)

  const perforated = new T.Shape()
  perforated.absarc(0, 0, 0.0305, 0, 2 * Math.PI, false)
  for (let row = -6; row <= 6; row++) {
    for (let col = -6; col <= 6; col++) {
      const x = (col + Math.abs(row % 2) / 2) * 0.0047,
        y = row * 0.00407
      if (Math.hypot(x, y) > 0.0257) continue
      const hole = new T.Path()
      for (let i = 0; i <= 8; i++) {
        const a = (-i * Math.PI) / 4,
          px = x + 0.00143 * Math.cos(a),
          py = y + 0.00143 * Math.sin(a)
        if (i === 0) hole.moveTo(px, py)
        else hole.lineTo(px, py)
      }
      perforated.holes.push(hole)
    }
  }
  const grille = new T.Mesh(
    new T.ExtrudeGeometry(perforated, {
      depth: 0.00065,
      bevelEnabled: false,
      curveSegments: 32,
    }),
    new T.MeshStandardMaterial({
      color: '#adb1b1',
      metalness: 0.45,
      roughness: 0.48,
    }),
  )
  grille.name = 'Speaker grille'
  inset.add(grille)
}

export async function loadVisuals(links: Map<string, T.Group>) {
  const { scene } = await new GLTFLoader().loadAsync(
    '/assets/robots/pm01-edu.glb',
  )
  // Each CAD assembly is in its native joint frame. Fixed sensor and sole
  // frames have no mesh; the shoes are part of the left and right ankle rolls.
  for (const [name, group] of links) {
    const assembly = scene.getObjectByName(name)
    if (!assembly) continue
    assembly.name = name + ' visuals'
    group.add(assembly)
  }
  const torso = links.get('LINK_TORSO_YAW')!
  const insert = torso.getObjectByName('LINK_TORSO_YAW_surface_2') as T.Mesh
  // Retain the moulded lower cover and use the requested monochrome finish.
  // The source material is also used elsewhere, so tint this part only.
  const finish = (insert.material as T.MeshStandardMaterial).clone()
  finish.color.set('#a9b0b2')
  insert.material = finish
  fitSpeaker(torso)
  for (const group of links.values())
    group.traverse((object) => {
      if (object instanceof T.Mesh)
        object.castShadow = object.receiveShadow = true
    })
}
