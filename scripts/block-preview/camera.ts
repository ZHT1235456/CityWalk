import * as T from 'three'
import { districtLighting } from '../../src/three/districtLighting'
export { lens } from '../../src/three/streetLens'

export function lighting(scene: T.Scene, renderer: T.WebGLRenderer) {
  const rig = districtLighting(scene, renderer, 0.006)
  const anchor = new T.Vector3()
  return {
    set: (value: number) => rig.set(value ? 'dusk' : 'day'),
    move: (x: number) => rig.move(anchor.set(x, 1, -4)),
  }
}
