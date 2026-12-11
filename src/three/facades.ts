import * as T from 'three'
import { interiorAtlas } from './architecturalPaint'

const roomsAcross = 8
const texelsPerRoom = 64

// Coverage and colour weights are stored together. Mipmaps can then average
// complete windows, including their frames, blinds and unlit wall area.
function facadePanels() {
  const side = roomsAcross * texelsPerRoom
  const data = new Uint8Array(4 * side * side * 4)
  const coverage = (n: number, low: number, high: number) =>
    Math.max(
      0,
      Math.min(n + 1, high * texelsPerRoom) - Math.max(n, low * texelsPerRoom),
    )
  let seed = 177
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let family = 0; family < 4; family++) {
    const curtain = family === 1,
      home = family === 2
    const jamb = curtain ? 0.032 : home ? 0.157 : 0.123
    const sill = curtain ? 0.205 : home ? 0.285 : 0.265
    const head = curtain ? 0.969 : 0.863
    for (let row = 0; row < roomsAcross; row++) {
      for (let col = 0; col < roomsAcross; col++) {
        const light = random(),
          shade = random(),
          curtainWidth = random() * 0.21 + 0.08
        const blindY = 0.4 + random() * 0.47
        const split = home ? 0.63 : 0.5
        for (let y = 0; y < texelsPerRoom; y++) {
          const fy = (y + 0.5) / texelsPerRoom
          const glazedY = coverage(y, sill, head)
          const transom = curtain ? coverage(y, 0.722, 0.744) : 0
          const shadow =
            (1 - Math.min(1, Math.max(0, (head - fy) / 0.105))) * 0.32
          for (let x = 0; x < texelsPerRoom; x++) {
            const fx = (x + 0.5) / texelsPerRoom,
              edge = Math.min(fx, 1 - fx)
            const pane =
              glazedY *
              coverage(x, jamb, 1 - jamb) *
              (1 - coverage(x, split - 0.01, split + 0.01)) *
              (1 - transom)
            const edgeLight = Math.min(1, Math.max(0, (edge - jamb) / 0.062))
            let wall = curtain ? 0.54 : 0.95
            if (curtain) {
              // Enamel spandrel, pressure caps and a narrow aluminium highlight.
              if (fy < 0.055) wall = 0.38
              if (fy > 0.065 && fy < 0.089) wall = 0.77
              if (edge < jamb && glazedY) wall = edge < 0.012 ? 0.65 : 0.34
              if ((Math.abs(fx - split) < 0.013 && glazedY) || transom)
                wall = 0.31
            } else {
              const opening =
                edge > jamb - 0.04 && fy > sill - 0.038 && fy < head + 0.038
              if (opening) wall = 0.48
              if (fy < sill && fy > sill - 0.038 && edge > jamb - 0.051)
                wall = 0.99
              if (fy < sill - 0.038 && fy > sill - 0.088 && edge > jamb - 0.055)
                wall = 0.71
              if (fy < 0.022 || edge < 0.008) wall = 0.78
            }
            const shadeCover =
              shade < 0.35
                ? coverage(y, blindY, head)
                : shade > 0.65
                  ? 1 -
                    coverage(
                      x,
                      jamb + curtainWidth,
                      1 - jamb - curtainWidth * 0.55,
                    )
                  : 0
            const slats =
              shade < 0.35
                ? 0.82 + 0.18 * Math.cos(fy * 2 * Math.PI * 13)
                : 0.89 + 0.11 * Math.cos(fx * 2 * Math.PI * 10)
            const i =
              ((family * side + row * texelsPerRoom + y) * side +
                col * texelsPerRoom +
                x) *
              4
            data[i] = Math.round(255 * pane)
            data[i + 1] = Math.round(
              255 *
                pane *
                (0.16 + 0.74 * light) *
                (0.72 + 0.28 * edgeLight) *
                (1 - shadow),
            )
            data[i + 2] = Math.round(255 * pane * shadeCover * slats)
            data[i + 3] = Math.round(
              255 * (1 - pane) * wall * (0.964 + 0.035 * light),
            )
          }
        }
      }
    }
  }
  const texture = new T.DataArrayTexture(data, side, side, 4)
  texture.wrapS = texture.wrapT = T.RepeatWrapping
  texture.magFilter = T.LinearFilter
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.anisotropy = 8
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

// Integral of a periodic stripe over the pixel's footprint in world units.
const stripeFilter = `
  float bandIntegral(float v, float lo, float hi) {
    return floor(v) * (hi-lo) + clamp(fract(v)-lo, 0., hi-lo);
  }
  float bandCoverage(float v, float lo, float hi) {
    float w = max(fwidth(v), .001);
    return clamp((bandIntegral(v+w*.5,lo,hi)-bandIntegral(v-w*.5,lo,hi))/w,0.,1.);
  }`

function localTexture(name: string, color = false) {
  const texture = new T.TextureLoader().load('/assets/city/' + name + '.webp')
  texture.wrapS = T.RepeatWrapping
  texture.wrapT = color ? T.ClampToEdgeWrapping : T.RepeatWrapping
  if (color) texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

// Two prefiltered panoramas of this district, captured at street and upper-floor height.
// The reflection follows each camera's own view ray. No extra scene pass is needed at runtime.
export function buildingTextures(nightfall: T.IUniform<number>) {
  return {
    streetLight: localTexture('street-light', true),
    upperLight: localTexture('upper-light', true),
    grain: localTexture('stone-grain'),
    rooms: interiorAtlas(),
    nightfall,
  }
}
type Finishes = ReturnType<typeof buildingTextures>
const reflectionGLSL = `
  uniform float nightfall;
  uniform sampler2D streetLight, upperLight;
  vec3 streetReflection(vec3 viewRay, vec3 normalWorld, float height){
    vec3 r=reflect(-viewRay,normalWorld);
    vec2 uv=vec2(.5+atan(r.z,r.x)*.15915494,.5+asin(clamp(r.y,-1.,1.))*.31830989);
    float lod=clamp(log2(1.+180.*length(fwidth(r))),1.4,7.);
    return mix(textureLod(streetLight,uv,lod).rgb,textureLod(upperLight,uv,lod+.4).rgb,
               smoothstep(5.,40.,height));
  }
  `
function setLightUniforms(
  s: T.WebGLProgramParametersWithUniforms,
  finishes: Finishes,
) {
  s.uniforms.nightfall = finishes.nightfall
  s.uniforms.streetLight = { value: finishes.streetLight }
  s.uniforms.upperLight = { value: finishes.upperLight }
}

export function facadeMaterial(finishes: Finishes) {
  const m = new T.MeshStandardMaterial({
    color: 'white',
    roughness: 0.83,
    metalness: 0.055,
  })
  const panels = facadePanels()
  m.addEventListener('dispose', () => {
    panels.dispose()
    for (const value of Object.values(finishes))
      if (value instanceof T.Texture) value.dispose()
  })
  m.onBeforeCompile = (s) => {
    setLightUniforms(s, finishes)
    s.uniforms.facadePanels = { value: panels }
    s.uniforms.interiorRooms = { value: finishes.rooms }
    s.uniforms.stoneGrain = { value: finishes.grain }
    const varyings =
      'varying vec2 faceUV; flat varying vec2 faceInfo; varying vec3 faceWorld; flat varying vec3 faceRight, faceNormal;\n'
    s.vertexShader =
      'attribute vec2 facadeInfo; attribute vec2 facadeOrigin; ' +
      varyings +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        faceUV=facadeOrigin+vec2((position.x+.5)*length(instanceMatrix[0].xyz),(position.y+.5)*length(instanceMatrix[1].xyz));
        faceInfo=facadeInfo; faceWorld=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;
        faceRight=normalize(mat3(modelMatrix)*instanceMatrix[0].xyz);
        faceNormal=normalize(mat3(modelMatrix)*mat3(instanceMatrix)*normal);`,
      )
    s.fragmentShader =
      'uniform highp sampler2DArray facadePanels; uniform sampler2D stoneGrain, interiorRooms;\n' +
      varyings +
      reflectionGLSL +
      stripeFilter +
      '\n' +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float family=faceInfo.x, seed=faceInfo.y;
        bool curtain=family==1., home=family==2., civic=family==4.;
        vec2 bay=vec2(curtain?2.45:home?2.65:3.05, home?3.04:3.5);
        vec2 room=faceUV/bay, tile=(room+floor(vec2(seed,seed*1.37)))/8.;
        float layer=min(3.,family);
        vec2 dx=dFdx(tile)*1.55, dy=dFdy(tile)*1.55;
        vec4 w=textureGrad(facadePanels,vec3(tile,layer),dx,dy);
        vec2 footprint=fwidth(room);
        float unresolved=smoothstep(.085,.49,max(footprint.x,footprint.y));
        vec4 average=textureLod(facadePanels,vec3(tile,layer),9.);
        w=mix(w,average,unresolved);
        vec3 viewRay=normalize(cameraPosition-faceWorld);
        float cosine=abs(dot(viewRay,faceNormal));
        vec2 sight=vec2(dot(viewRay,faceRight),viewRay.y)/max(.28,cosine);
        // Project the sight line past the outer jamb to the glazing and the blind behind it.
        vec2 inset=tile-sight*(curtain?.085:.19)/(bay*8.);
        vec4 inner=textureGrad(facadePanels,vec3(inset,layer),dx,dy);
        inner=mix(inner,average,unresolved);
        float grain=texture2D(stoneGrain,faceUV*.75).r-.5;
        float patina=texture2D(stoneGrain,vec2(faceUV.x*.073,faceUV.y*.031)+seed).r-.5;
        float jointX=bandCoverage(faceUV.x/(home?1.31:1.72),.983,1.);
        float jointY=bandCoverage(faceUV.y/.79,.977,1.);
        vec3 stone=diffuseColor.rgb*(.97+.14*grain+.16*patina-.15*max(jointX,jointY));
        if(curtain) stone=mix(diffuseColor.rgb,vec3(.22,.25,.245),.40)*(.96+.07*patina);
        vec3 refl=streetReflection(viewRay,faceNormal,faceUV.y);
        float fresnel=.22+.49*pow(1.-cosine,3.);
        float roomLight=inner.g/max(.012,inner.r);
        float blind=clamp(inner.b/max(.012,inner.r),0.,1.);
        vec3 roomColor=mix(vec3(.024,.044,.046),vec3(.19,.22,.19),roomLight);
        vec3 curtainColor=mix(vec3(.26,.26,.223),vec3(.51,.47,.38),roomLight);
        vec3 behind=mix(roomColor,curtainColor,blind*.90);
        vec3 glass=mix(behind,refl*vec3(.78,.91,.95),fresnel);
        glass*=mix(vec3(1.),vec3(.54,.61,.76),nightfall);
        vec3 reveal=stone*mix(.40,.66,clamp(.5+.3*sight.x,0.,1.));
        float depth=clamp(inner.r/max(.01,w.r),0.,1.);
        vec3 upper=stone*w.a+w.r*mix(reveal,glass,depth);
        if(family==3.) upper=mix(stone*.94,upper,.46);
        float aa=max(.14,fwidth(faceUV.y)*.5);
        float lobby=family<3.?1.-smoothstep(3.62-aa,3.62+aa,faceUV.y):0.;
        float doors=bandCoverage(room.x,.06,.94)*smoothstep(.26-aa,.26+aa,faceUV.y)*.94;
        diffuseColor.rgb=mix(upper,mix(stone*.92,glass,doors),lobby);
        float glassAmount=mix(w.r,doors,lobby);
        if(civic){
          diffuseColor.rgb=stone*(.76+.2*bandCoverage(faceUV.y/1.1,.075,.95));
          glassAmount=0.;
        }
        // The same world-space rooms are visible from the head and street cameras.
        // Let distant bays decay to their area average at the facade filter footprint.
        vec2 roomUV=tile-sight*.29/(bay*8.);
        vec3 lamps=textureGrad(interiorRooms,roomUV,dx,dy).rgb;
        lamps=mix(lamps,textureLod(interiorRooms,roomUV,9.).rgb,unresolved);
        float transmission=glassAmount*mix(depth,1.,lobby)*(1.-.46*blind)*(.75+.25*cosine);
        if(family==5.){
          float clerestory=bandCoverage(faceUV.y/3.5,.67,.93);
          float rib=bandCoverage(faceUV.x/1.22,.95,1.);
          diffuseColor.rgb=mix(stone*(.83-.14*rib),glass,clerestory*.84);
          glassAmount=clerestory*.84;
          transmission*=clerestory*.48;
        }
        if(family==3.) transmission*=.3;
        vec3 roomGlow=lamps*(curtain?vec3(1.05,.89,.70):vec3(2.22,1.39,.68))
                      *transmission*nightfall;`,
      )
    s.fragmentShader = s.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\ntotalEmissiveRadiance += roomGlow;',
    )
    s.fragmentShader = s.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
          roughnessFactor=mix(roughnessFactor,.38,glassAmount*(1.-.54*unresolved));`,
    )
  }
  return m
}

export function shopGlass(finishes: Finishes) {
  const material = new T.MeshStandardMaterial({
    transparent: true,
    depthWrite: false,
    roughness: 0.38,
    color: '#d7e3dc',
  })
  material.onBeforeCompile = (s) => {
    setLightUniforms(s, finishes)
    s.vertexShader =
      'varying vec3 paneWorld, paneNormal;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
       paneWorld=(modelMatrix*vec4(position,1.)).xyz; paneNormal=normalize(mat3(modelMatrix)*normal);`,
      )
    s.fragmentShader =
      'varying vec3 paneWorld, paneNormal;\n' +
      reflectionGLSL +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
      vec3 viewRay=normalize(cameraPosition-paneWorld);
      float glancing=pow(1.-abs(dot(viewRay,normalize(paneNormal))),2.);
      diffuseColor.rgb=.023+streetReflection(viewRay,normalize(paneNormal),2.)*vec3(.70,.83,.81);
      diffuseColor.rgb*=1.-.40*nightfall;
      diffuseColor.a=(.20+.33*glancing)*(1.-.26*nightfall);`,
      )
  }
  return material
}

export function shopFinish(finishes: Finishes) {
  const m = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 })
  m.onBeforeCompile = (s) => {
    s.uniforms.stoneGrain = { value: finishes.grain }
    s.uniforms.nightfall = finishes.nightfall
    s.vertexShader =
      'varying vec3 shopPoint,shopN;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nshopPoint=position;shopN=normal;',
      )
    s.fragmentShader =
      'uniform sampler2D stoneGrain; uniform float nightfall; varying vec3 shopPoint,shopN;\n' +
      stripeFilter +
      '\n' +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
      vec2 uv=abs(shopN.y)>.6?shopPoint.xz:abs(shopN.x)>.7?shopPoint.zy:shopPoint.xy;
      float grain=texture2D(stoneGrain,uv*.74).r-.5;
      float neutral=1.-smoothstep(.095,.29,max(max(vColor.r,vColor.g),vColor.b)-min(min(vColor.r,vColor.g),vColor.b));
      float block=max(bandCoverage(uv.x/1.35,.988,1.),bandCoverage(uv.y/.65,.979,1.));
      float mineral=neutral*smoothstep(.11,.39,dot(vColor.rgb,vec3(.3,.59,.11)));
      float inside=smoothstep(.18,2.85,-shopPoint.z);
      float recess=mix(1.,.53,inside)*(1.-.12*inside*max(0.,-shopN.y));
      diffuseColor.rgb*=recess*(1.+grain*(.045+.16*mineral)-.19*mineral*block);
      `,
      ).replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float spill=smoothstep(.08,1.1,-shopPoint.z)
          *(.75+.25*cos(shopPoint.x*1.85))*(.76+.24*max(0.,shopN.y));
        totalEmissiveRadiance+=nightfall*spill*sqrt(max(vColor.rgb,vec3(0.)))*vec3(.69,.38,.15);`,
      )
  }
  return m
}

export function roofMaterial(finishes: Finishes) {
  const m = new T.MeshStandardMaterial({
    vertexColors: true,
    side: T.DoubleSide,
    roughness: 0.77,
    metalness: 0.09,
  })
  m.onBeforeCompile = (s) => {
    s.uniforms.stoneGrain = { value: finishes.grain }
    s.vertexShader =
      'varying vec2 roofUV;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n roofUV=position.xz;',
      )
    s.fragmentShader =
      'uniform sampler2D stoneGrain; varying vec2 roofUV;\n' +
      stripeFilter +
      '\n' +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
       vec2 tiles = roofUV / vec2(1.75,5.9);
       float across = bandCoverage(tiles.x+.5,.485,.515);
       float along = bandCoverage(tiles.y+.5,.49,.51);
       float weather=texture2D(stoneGrain,roofUV*.091).r-.5;
       diffuseColor.rgb *= .95+.23*weather-.21*(across+along-across*along);`,
      )
  }
  return m
}
