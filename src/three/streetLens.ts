import * as T from 'three'

// The city uses logarithmic depth over a kilometre-wide district. Keep robot-scale
// focus and occlusion in metres even at the far end of its route.
export function lens(renderer: T.WebGLRenderer) {
  const size = new T.Vector2()
  const hdr = renderer.extensions.has('EXT_color_buffer_float')
  const target = new T.WebGLRenderTarget(1, 1, {
    type: hdr ? T.HalfFloatType : T.UnsignedByteType,
    samples: Math.min(2, renderer.capabilities.maxSamples),
    depthBuffer: true,
  })
  target.depthTexture = new T.DepthTexture(1, 1, T.UnsignedIntType)
  const uniforms = {
    frame: { value: target.texture },
    depthMap: { value: target.depthTexture },
    pixel: { value: new T.Vector2() },
    clip: { value: new T.Vector2() },
    frustum: { value: new T.Vector2() },
    focus: { value: 31 },
    soft: { value: 1 },
    dusk: { value: 1 },
  }
  const material = new T.ShaderMaterial({
    uniforms,
    defines: {
      LOGARITHMIC_SCENE: Number(renderer.capabilities.logarithmicDepthBuffer),
    },
    depthTest: false,
    depthWrite: false,
    vertexShader: `varying vec2 st;void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader: `varying vec2 st;uniform sampler2D frame,depthMap;uniform vec2 pixel,clip,frustum;uniform float focus,soft,dusk;
      float metric(float raw){
        #if LOGARITHMIC_SCENE == 1
          return exp2(raw*log2(clip.y+1.))-1.;
        #else
          return clip.x*clip.y/(clip.y-raw*(clip.y-clip.x));
        #endif
      }
      vec3 viewPosition(vec2 uv,float dist){return vec3((uv*2.-1.)*frustum*dist,-dist);}
      void main(){
        float dep=texture2D(depthMap,st).r;
        float dist=metric(dep);
        vec3 pos=viewPosition(st,dist),normal=cross(dFdx(pos),dFdy(pos));
        normal/=max(length(normal),1.e-8);
        float occlusion=0.;
        float blur=smoothstep(.14,.85,abs(dist-focus)/max(focus,1.))*soft;
        vec3 origin=texture2D(frame,st).rgb, sum=origin*2., bloom=vec3(0.);
        for(int i=0;i<6;i++){float a=float(i)*1.047198;
          vec2 off=vec2(cos(a),sin(a))*pixel;
          vec3 v=texture2D(frame,st+off*(.52+blur*2.75)).rgb;
          sum+=v;
          vec3 light=texture2D(frame,st+off*3.6).rgb;
          bloom+=max(vec3(0.),light-vec3(.84))*max(0.,dot(light,vec3(.22,.68,.10))-.65);
          if(dist<90.){
            vec2 ray=vec2(cos(a),sin(a))/(2.*frustum*max(dist,.1));
            for(int j=0;j<2;j++){float reach=j==0?.29:.82;vec2 uv=clamp(st+ray*reach,vec2(.001),vec2(.999));
              vec3 d=viewPosition(uv,metric(texture2D(depthMap,uv).r))-pos;
              float h=length(d);occlusion+=max(0.,dot(normal,d)/max(h,.001)-.085)*(1.-smoothstep(.03,reach*2.2,h));
            }
          }
        }
        vec3 col=mix(origin,sum*.125,blur);
        col*=1.-clamp(occlusion*.095,0.,.48);
        col+=min(bloom*.032,vec3(.19))*(.38+.62*dusk);
        float shade=1.-smoothstep(.07,.7,dot(col,vec3(.2126,.7152,.0722)));
        col*=mix(vec3(1.),vec3(.83,.90,1.045),shade*dusk);
        col*=1.-.075*dot(st-.5,st-.5);
        gl_FragColor=vec4(col,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
  const quad = new T.Scene()
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material)
  quad.add(mesh)
  const screen = new T.Camera()
  function resize() {
    renderer.getDrawingBufferSize(size)
    const ratio = Math.min(1, Math.sqrt((1440 * 810) / (size.x * size.y)))
    size.multiplyScalar(ratio).floor()
    target.setSize(size.x, size.y)
    uniforms.pixel.value.set(1 / size.x, 1 / size.y)
  }
  function draw(
    scene: T.Scene,
    camera: T.PerspectiveCamera,
    focus: number,
    soft: number,
    dusk: boolean,
  ) {
    uniforms.focus.value = focus
    uniforms.soft.value = soft
    uniforms.dusk.value = Number(dusk)
    uniforms.clip.value.set(camera.near, camera.far)
    const tan = Math.tan(T.MathUtils.degToRad(camera.fov / 2))
    uniforms.frustum.value.set(tan * camera.aspect, tan)
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    renderer.render(quad, screen)
  }
  function dispose() {
    target.dispose()
    material.dispose()
    mesh.geometry.dispose()
  }
  return { resize, draw, dispose }
}
