import * as T from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

export type StreetLight = 'day' | 'dusk'

export function districtLighting(
  scene: T.Scene,
  renderer: T.WebGLRenderer,
  fogDensity: number,
) {
  const nightfall = { value: 1 }

  const sky = new T.HemisphereLight('#bdced9', '#847973', 1)
  const sun = new T.DirectionalLight('#ffce99', 2.08)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, {
    left: -39,
    right: 39,
    top: 30,
    bottom: -30,
    near: 1,
    far: 370,
  })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.normalBias = 0.026
  sun.shadow.bias = -0.00024
  scene.add(sky, sun, sun.target)
  const pmrem = new T.PMREMGenerator(renderer),
    room = new RoomEnvironment()
  const reflection = pmrem.fromScene(room, 0.06)
  scene.environment = reflection.texture
  room.dispose()
  pmrem.dispose()
  scene.fog = new T.FogExp2(0xb3abb4, fogDensity)
  const dome = new T.Mesh(
    new T.SphereGeometry(178, 32, 18),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        low: { value: new T.Color() },
        high: { value: new T.Color() },
        sunColor: { value: new T.Color() },
        sunDirection: { value: new T.Vector3() },
      },
      vertexShader: `varying vec3 skyDir;void main(){skyDir=position;
      vec4 clip=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);gl_Position=clip.xyww;}`,
      fragmentShader: `varying vec3 skyDir;uniform vec3 low,high,sunColor,sunDirection;void main(){
      vec3 n=normalize(skyDir);vec3 c=mix(low,high,pow(max(0.,n.y),.60));
      c+=sunColor*pow(max(0.,dot(n,sunDirection)),18.);
      gl_FragColor=vec4(c,1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
    }),
  )
  dome.renderOrder = -10
  dome.frustumCulled = false
  scene.add(dome)
  const set = (phase: StreetLight) => {
    const v = phase === 'dusk'
    nightfall.value = Number(v)
    offset.set(-39, v ? 24 : 52, v ? -18 : 19).normalize()
    dome.material.uniforms.sunDirection.value.copy(offset)
    offset.multiplyScalar(184)
    right.crossVectors(worldUp, offset).normalize()
    up.crossVectors(offset, right).normalize()
    sky.color.set(v ? '#abbde8' : '#c1d8ea')
    sky.groundColor.set(v ? '#61566c' : '#7a7971')
    sky.intensity = v ? 0.63 : 0.87
    scene.environmentIntensity = v ? 0.28 : 0.42
    sun.color.set(v ? '#ffc190' : '#ffecd4')
    sun.intensity = v ? 2.55 : 2.8
    const h = dome.material.uniforms
    h.low.value.set(v ? '#e4b599' : '#d5e4e4')
    h.high.value.set(v ? '#7587a4' : '#7baacc')
    h.sunColor.value.set(v ? '#ba7956' : '#a19b88')
    ;(scene.fog as T.FogExp2).color.set(v ? '#bcaab1' : '#becfce')
    renderer.toneMappingExposure = v ? 0.91 : 1.0
  }
  // Snap the shadow projection to its texels. A moving camera must not make coping edges shimmer.
  const right = new T.Vector3(),
    up = new T.Vector3(),
    offset = new T.Vector3(),
    worldUp = new T.Vector3(0, 1, 0)
  const move = (subject: T.Vector3) => {
    const target = sun.target.position.copy(subject)
    const snap = (axis: T.Vector3, span: number, pixels: number) => {
      const size = span / pixels,
        along = target.dot(axis)
      target.addScaledVector(axis, Math.round(along / size) * size - along)
    }
    snap(right, 78, sun.shadow.mapSize.x)
    snap(up, 60, sun.shadow.mapSize.y)
    sun.position.copy(target).add(offset)
  }
  set('dusk')
  const dispose = () => {
    reflection.dispose()
    sun.shadow.dispose()
  }
  return { set, move, nightfall, dispose }
}
