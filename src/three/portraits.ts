import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { disposeGraph } from './geometry'

const profiles = [
  'resident',
  'commuter',
  'plait',
  'plait-round',
  'senior',
] as const
export type FaceProfile = (typeof profiles)[number]
export type PortraitSet = Map<FaceProfile, [T.Mesh, T.Mesh]>

export function faceProfile(
  variant: number,
  senior: boolean,
  braided: boolean,
): FaceProfile {
  if (senior) return 'senior'
  if (braided) return Math.floor(variant / 5) % 2 ? 'plait' : 'plait-round'
  return variant % 3 ? 'commuter' : 'resident'
}

export async function loadPortraits() {
  const group = (
    await new GLTFLoader().loadAsync('/assets/people/portraits.glb')
  ).scene
  const portraits: PortraitSet = new Map()
  try {
    for (const profile of profiles) {
      const near = group.getObjectByName(profile)
      const far = group.getObjectByName(profile + '-far')
      if (!(near instanceof T.Mesh) || !(far instanceof T.Mesh))
        throw Error('行人脸部模型不完整')
      portraits.set(profile, [near, far])
    }
    // All five faces share one material. Only skin follows the walker's palette.
    const material = portraits.get('resident')![0]
      .material as T.MeshStandardMaterial
    if (!material.map?.image) throw Error('行人面部贴图读取失败')
    const image = material.map.image
    if (image instanceof ImageBitmap)
      material.map.addEventListener('dispose', () => image.close())
    material.alphaToCoverage = true
    const reference = new T.Color('#ca9d83')
    material.onBeforeCompile = (shader) => {
      shader.uniforms.portraitSkinReference = { value: reference }
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float _region; varying float portraitRegion; uniform vec3 portraitSkinReference;',
        )
        .replace(
          '#include <color_vertex>',
          `#include <color_vertex>
          portraitRegion = _region;
          #ifdef USE_INSTANCING_COLOR
            vColor.rgb = mix(instanceColor.rgb / portraitSkinReference, vec3(1.), step(.5, _region));
          #endif`,
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying float portraitRegion;',
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          if (portraitRegion > .5) roughnessFactor = portraitRegion < 1.5 ? .21 : .68;`,
        )
    }
    return { group, portraits }
  } catch (error) {
    disposeGraph(group)
    throw error
  }
}
