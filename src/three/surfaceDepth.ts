import * as T from 'three'
import type { DepthImage } from '../depthImage'

const width = 384,
  height = 216

// Read the depth attachment of the actual head view. This preserves skinned
// poses, instanced geometry and the leaf materials' alpha cutouts.
export class SurfaceDepth {
  private camera = new T.PerspectiveCamera()
  private sensor = new T.WebGLRenderTarget(width, height, {
    depthTexture: new T.DepthTexture(width, height, T.UnsignedIntType),
  })
  private packed = new T.WebGLRenderTarget(width, height, {
    depthBuffer: false,
  })
  private bytes = new Uint8Array(width * height * 4)
  private samples = new Uint16Array(width * height)
  private screen = new T.Scene()
  private orthographic = new T.Camera()
  private plane = new T.PlaneGeometry(2, 2)
  private material: T.ShaderMaterial

  constructor(private renderer: T.WebGLRenderer) {
    this.camera.name = 'Head surface range'
    this.material = new T.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      defines: {
        LOG_SCENE: Number(renderer.capabilities.logarithmicDepthBuffer),
      },
      uniforms: {
        surface: { value: this.sensor.depthTexture },
        clip: { value: new T.Vector2() },
        frustum: { value: new T.Vector2() },
      },
      vertexShader:
        'varying vec2 st; void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: `varying vec2 st; uniform sampler2D surface; uniform vec2 clip,frustum;
        void main(){
          float raw=texture2D(surface,st).r;
          #if LOG_SCENE == 1
            float axial=exp2(raw*log2(clip.y+1.))-1.;
          #else
            float axial=clip.x*clip.y/(clip.y-raw*(clip.y-clip.x));
          #endif
          float metres=axial*length(vec3((st*2.-1.)*frustum,1.));
          float code=(raw>=1. || metres>=clip.y) ? 65535. : floor(65534.*metres/clip.y+.5);
          gl_FragColor=vec4(floor(code/256.),mod(code,256.),0.,255.)/255.;
        }`,
    })
    this.screen.add(new T.Mesh(this.plane, this.material))
  }

  async read(
    scene: T.Scene,
    head: T.PerspectiveCamera,
    range: number,
  ): Promise<DepthImage> {
    const gl = this.renderer,
      cam = this.camera
    head.updateWorldMatrix(true, false)
    head.matrixWorld.decompose(cam.position, cam.quaternion, cam.scale)
    cam.near = head.near
    cam.far = range
    cam.aspect = width / height
    cam.fov = head.fov
    cam.updateProjectionMatrix()
    const tan = Math.tan(T.MathUtils.degToRad(cam.fov / 2))
    this.material.uniforms.frustum.value.set(tan * cam.aspect, tan)
    this.material.uniforms.clip.value.set(cam.near, range)

    const target = gl.getRenderTarget(),
      shadows = gl.shadowMap.autoUpdate
    let read: Promise<unknown>
    try {
      gl.shadowMap.autoUpdate = false
      gl.setRenderTarget(this.sensor)
      gl.render(scene, cam)
      gl.setRenderTarget(this.packed)
      gl.render(this.screen, this.orthographic)
      read = gl.readRenderTargetPixelsAsync(
        this.packed,
        0,
        0,
        width,
        height,
        this.bytes,
      )
    } finally {
      gl.setRenderTarget(target)
      gl.shadowMap.autoUpdate = shadows
    }
    await read
    for (let y = 0; y < height; y++) {
      let src = (height - 1 - y) * width * 4,
        dest = y * width
      for (let x = 0; x < width; x++, src += 4) {
        this.samples[dest++] = (this.bytes[src] << 8) | this.bytes[src + 1]
      }
    }
    return { width, height, range, samples: this.samples }
  }

  dispose() {
    this.sensor.dispose()
    this.packed.dispose()
    this.material.dispose()
    this.plane.dispose()
  }
}
