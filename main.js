// three.js r188 and three-mesh-bvh, packed in vendor.js
import { THREE, EffectComposer, RenderPass, ShaderPass, UnrealBloomPass, MeshBVH } from './vendor.js';

const Q = new URLSearchParams(location.search + '&' + location.hash.slice(1)), $ = s => document.querySelector(s);
const TOUCH = matchMedia('(pointer: coarse)').matches, WEAK = (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4, LOW = Q.has('low') || !Q.has('hq') && (TOUCH || WEAK);   // phones, tablets and small computers get the lighter setting by themselves
const V3 = (a) => new THREE.Vector3(...a);
const bar = $('#bar i'), msg = $('#msg');
let done = 0, total = 1; const step = t => { done++; bar.style.width = Math.min(100, 100 * done / total) + '%'; if (t) msg.textContent = t; };

/* ---------- loading ---------- */
const DIR = window.KIVULI_DATA || 'data/';
const bytes = s => { if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s); const t = atob(s), a = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i); return a; };
async function gz(u) { const r = await fetch(DIR + u); if (!r.ok) throw new Error(u + ' ' + r.status); const b = bytes((await r.json()).b64); if (b[0] !== 0x1f || b[1] !== 0x8b) return b.buffer; return await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); }
const TL = new THREE.TextureLoader(), texCache = {};
function tex(u, srgb, rep = true, o = {}) {
  const k = u; if (texCache[k]) return texCache[k]; total++;
  const t = texCache[k] = TL.load(DIR + u, x => { const i = x.image; if (LOW && i.width >= 1024 && /^[tq]_/.test(u) && !/art/.test(u)) { const c = document.createElement('canvas'); c.width = i.width / 2; c.height = i.height / 2; c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); x.image = c; x.needsUpdate = true; } step(); }, undefined, () => step());   // half-size materials keep phones within their memory
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = rep ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; t.anisotropy = LOW ? 4 : 8; Object.assign(t, o); return t;
}

/* ---------- shared light state ---------- */
const S = { uDay: { value: new THREE.Color(1, 1, 1) }, uLamp: { value: 1 }, uSun: { value: 1 }, uSh0: { value: null }, uSh1: { value: null }, uBl0: { value: null }, uM0: { value: new THREE.Matrix4() }, uM1: { value: new THREE.Matrix4() }, uGDd: { value: null }, uGDl: { value: null }, uGD: { value: new THREE.Vector4() }, uT: { value: 0 }, uSunDir: { value: new THREE.Vector3() }, uSunCol: { value: new THREE.Vector3(8, 7, 5) }, uTexel: { value: new THREE.Vector4() }, uNr: { value: 0 } };

const SHADOW = /* glsl */`
uniform highp sampler2DShadow uSh0, uSh1; uniform mat4 uM0, uM1; uniform float uSun; uniform vec4 uTexel; uniform vec3 uSunCol; varying vec3 vW;
float ign(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
float pcf(highp sampler2DShadow m, vec3 c, float r, float a){ float s=0.; for(int i=0;i<NTAP;i++){ float fi=float(i)+.5, d=sqrt(fi/float(NTAP)), t=fi*2.399963+a; s+=texture(m, vec3(c.xy+vec2(cos(t),sin(t))*d*r, c.z)); } return clamp(s/float(NTAP)*1.16-.16,0.,1.); }
float sunVis(vec3 wn){
  if(uSun<.001) return 0.; vec3 p=vW+wn*.006; vec4 a=uM0*vec4(p,1.); vec3 c=a.xyz; float an=ign(gl_FragCoord.xy)*6.2831;
  vec2 e=abs(c.xy-.5); if(max(e.x,e.y)<.49&&c.z<1.&&c.z>0.) return pcf(uSh0, vec3(c.xy,c.z-uTexel.z), uTexel.x, an);
  a=uM1*vec4(vW+wn*.03,1.); c=a.xyz; e=abs(c.xy-.5); if(max(e.x,e.y)>.495||c.z>1.) return 1.; return pcf(uSh1, vec3(c.xy,c.z-uTexel.w), uTexel.y, an); }
`.replaceAll('NTAP', LOW ? '6' : '14');

/* Every surface: baked bounce light (day + lamps), live sun with shadows, reflections from the room it stands in. */
function patch(m, kind, opt = {}) {
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { uDay: S.uDay, uLamp: S.uLamp, uSun: S.uSun, uSh0: S.uSh0, uSh1: S.uSh1, uM0: S.uM0, uM1: S.uM1, uTexel: S.uTexel, uT: S.uT, uSunDir: S.uSunDir, uSunCol: S.uSunCol });
    let v = sh.vertexShader, f = sh.fragmentShader, vd = 'varying vec3 vW;\n', fd = 'uniform vec3 uDay,uSunDir; uniform float uLamp;\n' + SHADOW, bake = 'vec3 bDay=vec3(0.),bLamp=vec3(0.);';
    v = v.replace('#include <project_vertex>', `#include <project_vertex>
      vec4 wP=vec4(transformed,1.);
      #ifdef USE_INSTANCING
        wP=instanceMatrix*wP;
      #endif
      vW=(modelMatrix*wP).xyz;`);
    if (kind === 'lm') {
      Object.assign(sh.uniforms, { uLd: { value: opt.day }, uLl: { value: opt.lamp }, uLs: { value: opt.scale } });
      vd += 'attribute vec2 luv; varying vec2 vL;\n'; v = v.replace('#include <begin_vertex>', '#include <begin_vertex>\n vL=luv;');
      fd += 'uniform sampler2D uLd,uLl; uniform vec2 uLs; varying vec2 vL;\n'; bake += 'bDay=texture2D(uLd,vL).rgb*uLs.x; bLamp=texture2D(uLl,vL).rgb*uLs.y;';
    } else if (kind === 'dl') { // doors carry two sets of baked light, shut and open, blended by how far they have swung
      Object.assign(sh.uniforms, { uLd: { value: opt.day }, uLl: { value: opt.lamp }, uLd2: { value: opt.day2 }, uLl2: { value: opt.lamp2 }, uLs: { value: opt.scale }, uOp: opt.open });
      vd += 'attribute vec2 luv; varying vec2 vL;\n'; v = v.replace('#include <begin_vertex>', '#include <begin_vertex>\n vL=luv;');
      fd += 'uniform sampler2D uLd,uLl,uLd2,uLl2; uniform vec2 uLs; uniform float uOp; varying vec2 vL;\n'; bake += 'bDay=mix(texture2D(uLd,vL).rgb,texture2D(uLd2,vL).rgb,uOp)*uLs.x; bLamp=mix(texture2D(uLl,vL).rgb,texture2D(uLl2,vL).rgb,uOp)*uLs.y;';
    } else if (kind === 'v') {
      Object.assign(sh.uniforms, { uLs: { value: opt.scale } });
      vd += 'attribute vec3 aDay,aLamp; varying vec3 vD,vP;\n'; v = v.replace('#include <begin_vertex>', '#include <begin_vertex>\n vD=aDay; vP=aLamp;');
      fd += 'uniform vec2 uLs; varying vec3 vD,vP;\n'; bake += 'bDay=pow(max(vD,0.),vec3(2.2))*uLs.x; bLamp=pow(max(vP,0.),vec3(2.2))*uLs.y;';
    } else if (kind === 'leaf') {
      Object.assign(sh.uniforms, { uGDd: S.uGDd, uGDl: S.uGDl, uGD: S.uGD, uLs: { value: opt.scale }, uSway: { value: opt.sway || 0 }, uNr: S.uNr });
      const swap = opt.side ? 'varying float vFd; ' : ''; // real leaves close by, flat sprays further off, exchanged grain by grain
      vd += swap + (opt.side ? 'uniform float uNr;\n' : ''); fd += swap;
      vd += `attribute float aAO; attribute vec4 iTint; uniform sampler2D uGDd,uGDl; uniform vec4 uGD; uniform vec2 uLs; uniform float uT,uSway; varying vec3 vD,vP; varying vec4 vTint;\n`;
      v = v.replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 ip=(modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.)).xyz; vec3 wp=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz; vec2 g=vec2((wp.x-uGD.x)/uGD.z,(-wp.z-uGD.y)/uGD.w);
        float hh=clamp((wp.y-ip.y)/3.,0.,1.); bool inn=all(greaterThan(g,vec2(0.)))&&all(lessThan(g,vec2(1.)));
        vec3 gd=inn?textureLod(uGDd,g,2.).rgb*uLs.x:vec3(.45,.5,.62); vec3 gl=inn?textureLod(uGDl,g,2.).rgb*uLs.y:vec3(0.);
        vec3 up=vec3(.50,.58,.80); vD=mix(gd*1.05,up,smoothstep(0.,1.,hh)*.85)*(.35+.75*aAO); vP=gl*(1.-hh)*.8; vTint=iTint;
        float w=sin(uT*1.3+ip.x*1.7+wp.x*.9)+.6*sin(uT*2.9+ip.z*2.3+wp.y*2.); transformed+=vec3(w,0.,w*.6)*uSway*smoothstep(0.,1.,(wp.y-ip.y)*.6); ${opt.side ? 'vFd=clamp((distance(ip,cameraPosition)-uNr*.92)/(uNr*.08+.0001),0.,1.);' : ''} ${opt.fade ? `transformed*=1.-smoothstep(${(opt.fade * .7).toFixed(1)},${opt.fade.toFixed(1)},distance(ip,cameraPosition));` : ''}`);
      fd += 'varying vec3 vD,vP; varying vec4 vTint;\n'; bake += 'bDay=vD; bLamp=vP;';
      f = f.replace('#include <map_fragment>', `${opt.side ? (opt.side > 0 ? 'if(ign(gl_FragCoord.xy)<vFd) discard;' : 'if(ign(gl_FragCoord.xy)>=vFd) discard;') : ''}\n#include <map_fragment>\n diffuseColor.rgb*=vTint.rgb; ${opt.a2c ? 'diffuseColor.a=clamp((diffuseColor.a-.42)/max(fwidth(diffuseColor.a),.0001)+.5,0.,1.); if(diffuseColor.a<.02) discard;' : ''}`);
      f = f.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n normal=normalize(vNormal);');
    }
    if (opt.con !== undefined) { // keep the picture's grain but steer its average colour
      sh.uniforms.uMean = { value: V3(opt.mean) }; sh.uniforms.uCon = { value: opt.con }; fd += 'uniform vec3 uMean; uniform float uCon;\n';
      f = f.replace('#include <map_fragment>', `vec4 tx=texture2D(map,vMapUv); ${opt.macro ? 'vec3 t2=texture2D(map,vMapUv*.137+.3).rgb; tx.rgb*=mix(vec3(1.),clamp(t2/uMean,.55,1.6),.55);' : ''} diffuseColor.rgb*=mix(uMean,tx.rgb,uCon);`);
    }
    if (opt.nr) { // normal in xy, roughness in z
      f = f.replace('#include <roughnessmap_fragment>', `float roughnessFactor=${opt.rough >= 0 ? 'roughness' : 'clamp(texture2D(normalMap,vNormalMapUv).b*' + (opt.rmul || 1).toFixed(2) + ',.04,1.)'};`);
      f = f.replace('#include <normal_fragment_maps>', `vec3 mapN; mapN.xy=(texture2D(normalMap,vNormalMapUv).xy*2.-1.)*normalScale; mapN.z=sqrt(max(.05,1.-dot(mapN.xy,mapN.xy))); normal=normalize(tbn*mapN);`);
    }
    const lb = THREE.ShaderChunk.lights_fragment_begin.replace('getDirectionalLightInfo( directionalLight, directLight );', `getDirectionalLightInfo( directionalLight, directLight ); float sv=sunVis(transformNormalByInverseViewMatrix(geometryNormal,viewMatrix)*${kind === 'leaf' ? '0.' : '1.'}); directLight.color*=sv;`);
    f = f.replace('#include <lights_fragment_begin>', lb.replace('IncidentLight directLight;', 'IncidentLight directLight; float svLeaf=0.;').replace('directLight.color*=sv;', 'directLight.color*=sv; svLeaf=sv;'));
    f = f.replace('#include <lights_fragment_maps>', `
      ${bake} vec3 bk=bDay*uDay*${opt.box ? '1.' : 'vec3(1.64,1.55,1.42)'}+bLamp*uLamp; ${opt.nr && kind !== 'leaf' ? 'bk*=clamp(1.+(normal.y-vNormal.y)*.0+(dot(normal,normalize(vNormal))-1.)*1.6,.45,1.);' : ''}
      irradiance+=bk*PI;
      #ifdef USE_ENVMAP
        vec3 ei=getIBLIrradiance(geometryNormal); ${kind === 'prop' ? 'irradiance+=ei*1.25; bk=ei;' : ''} float occ=clamp(dot(bk*PI,vec3(.3,.6,.1))/max(dot(ei,vec3(.3,.6,.1)),1e-4),0.,1.); radiance+=getIBLRadiance(geometryViewDir,geometryNormal,material.roughness)*mix(occ,1.,${opt.metal ? '.55' : '.0'}); ${opt.metal && opt.box ? 'radiance=mix(vec3(dot(radiance,vec3(.3,.6,.1)))*vec3(1.05,1.,.93),radiance,.3);' : ''}
      #endif`);
    if (kind === 'leaf') f = f.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      vec3 sl=normalize((viewMatrix*vec4(uSunDir,0.)).xyz); float bl=pow(clamp(dot(-geometryViewDir,sl)*.5+.5,0.,1.),2.)*.55+.25*clamp(-dot(normal,sl),0.,1.); reflectedLight.directDiffuse+=svLeaf*uSun*uSunCol*diffuseColor.rgb*vec3(1.25,1.25,.55)*bl*.32*vTint.w;`);
    if (opt.thin) f = f.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      { vec3 sl=normalize((viewMatrix*vec4(uSunDir,0.)).xyz); float tb=max(-dot(normalize(vNormal)*(gl_FrontFacing?1.:-1.),sl),0.); if(uSun>.001&&tb>0.){ vec3 keep=vW; vec4 a=uM0*vec4(vW+uSunDir*${(opt.thin[1]).toFixed(3)},1.); vec2 e=abs(a.xy-.5); float sv=max(e.x,e.y)<.49?pcf(uSh0,vec3(a.xy,a.z-uTexel.z),uTexel.x*1.6,ign(gl_FragCoord.xy)*6.2831):1.; reflectedLight.directDiffuse+=sv*uSun*uSunCol*diffuseColor.rgb*tb*${opt.thin[0].toFixed(3)}*RECIPROCAL_PI; } }`);
    if (opt.cloth) f = f.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      { float rim=pow(1.-clamp(dot(normal,geometryViewDir),0.,1.),3.); reflectedLight.indirectDiffuse*=1.+rim*${opt.cloth.toFixed(2)}; reflectedLight.directDiffuse*=1.+rim*${opt.cloth.toFixed(2)}; }`);
    if (opt.box) { // reflections line up with the room's walls
      Object.assign(sh.uniforms, { uBp: { value: opt.box.p }, uBl: { value: opt.box.lo }, uBh: { value: opt.box.hi }, uBr: { value: opt.box.inv }, uBf: { value: opt.box.fwd } });
      fd += `uniform vec3 uBp,uBl,uBh; uniform mat3 uBr,uBf; vec3 boxed(vec3 d){ vec3 r=uBr*d,p=uBr*(vW-uBp); r+=step(abs(r),vec3(1e-5))*2e-5; p=clamp(p,uBl+.01,uBh-.01); vec3 a=(uBh-p)/r,b=(uBl-p)/r; vec3 m=max(a,b); float t=min(min(m.x,m.y),m.z); return normalize(uBf*(p+r*max(t,.01))); }\n`;
      f = f.replace('#include <envmap_physical_pars_fragment>', THREE.ShaderChunk.envmap_physical_pars_fragment.replace('envMapRotation * reflectVec', 'boxed(reflectVec)'));
    }
    f = f.replace('#include <opaque_fragment>', 'if(!(outgoingLight.r+outgoingLight.g+outgoingLight.b<1e4)) outgoingLight=vec3(0.); outgoingLight=min(outgoingLight,vec3(6.));\n#include <opaque_fragment>');
    sh.vertexShader = vd + v; sh.fragmentShader = f.replace('#include <common>', '#include <common>\n' + fd);
  };
  m.customProgramCacheKey = () => kind + JSON.stringify([!!opt.nr, opt.rough >= 0, opt.con !== undefined, !!opt.macro, !!opt.box, !!opt.metal, !!opt.a2c, opt.rmul, opt.thin, opt.cloth, opt.side, opt.fade]);
  return m;
}

/* ---------- main ---------- */
function stop(t) { document.body.classList.remove('ready'); document.body.classList.add('failed'); if (!$('#load')) { const d = document.createElement('div'); d.id = 'load'; d.innerHTML = '<h1>Kivuli Orchard</h1><p id="msg" aria-live="polite"></p>'; document.body.appendChild(d); } $('#msg').textContent = t; const s = $('#still'); if (s) s.src = (window.KIVULI_DATA || 'data/') + 'still.webp'; }
let renderer; try { renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' }); } catch (e) { stop('This walkthrough needs 3D graphics (WebGL), and this browser cannot provide it right now. Turn on hardware acceleration in the browser settings, or open this page in a current Chrome, Edge, Safari or Firefox. The picture shows the living room.'); throw e; }
renderer.domElement.addEventListener('webglcontextlost', e => { e.preventDefault(); stop('The browser stopped the 3D view, usually because the device ran short of memory. Close other tabs and reload this page.'); });
renderer.shadowMap.enabled = false; renderer.toneMapping = THREE.NoToneMapping; $('#view').appendChild(renderer.domElement);
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(68, 1, .04, 900); cam.rotation.order = 'YXZ';
const state = { evening: false, lamps: true, ready: false, ev: 0, q: LOW ? 1.25 : 1.5, lite: 0 };
const EX = { eIn: 2.7, eOut: 7, dIn: 6.8, dOut: 1.12, dLamp: .24 }; window.K = { EX, state, cam, scene, renderer, S, THREE };

(async () => {
  const man = await (await fetch(DIR + 'manifest.json')).json(); window.K.man = man; total += 6;
  const [geo, pgeo, qgeo, skylo] = await Promise.all([gz('geometry.json').then(b => (step('Laying out the homes'), b)), gz('plants.json').then(b => (step('Planting the garden'), b)), gz('props.json').then(b => (step(), b)), gz('skylo.json').then(b => (step(), b))]);
  const SC = man.scale, sunDir = new THREE.Vector3(man.sun[0], man.sun[2], -man.sun[1]).normalize(); S.uSunDir.value.copy(sunDir); S.uSunCol.value.set(...man.sunC).multiplyScalar(man.sunE); S.uGD.value.set(...man.gd);
  const home = new THREE.Group(); { const [x, y, z] = man.home.p; home.position.set(x, z, -y); home.rotation.y = man.home.yaw * Math.PI / 180; home.updateMatrixWorld(true); }
  const H = (x, y, z) => home.localToWorld(new THREE.Vector3(x, z, -y));
  const lmTex = (u) => tex(u, true, false, { flipY: false, generateMipmaps: false, minFilter: THREE.LinearFilter, anisotropy: 1 });
  const LM = { lmL: { day: lmTex('lm_L_day.webp'), lamp: lmTex('lm_L_lamp.webp'), scale: new THREE.Vector2(SC.day / 4, SC.lamp) }, lmE: { day: lmTex('lm_E_day.webp'), lamp: lmTex('lm_E_lamp.webp'), scale: new THREE.Vector2(SC.day / 4, SC.lamp) }, lmJ: { day: lmTex('lm_J_day.webp'), lamp: lmTex('lm_J_lamp.webp'), scale: new THREE.Vector2(SC.day / 3, SC.lamp) }, dl: { day: lmTex('lm_DC_day.webp'), lamp: lmTex('lm_DC_lamp.webp'), day2: lmTex('lm_DO_day.webp'), lamp2: lmTex('lm_DO_lamp.webp'), scale: new THREE.Vector2(SC.day / 3, SC.lamp) }, gd: { day: lmTex('lm_G_day.webp'), lamp: lmTex('lm_G_lamp.webp'), scale: new THREE.Vector2(SC.day, .5) } };
  S.uGDd.value = LM.gd.day; S.uGDl.value = LM.gd.lamp;

  /* sky */
  const [sw, sh] = man.skylo, lo = new THREE.DataTexture(new Uint16Array((() => { const a = new Uint16Array(skylo), o = new Uint16Array(sw * sh * 4); for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { const s = ((sh - 1 - y) * sw + x) * 3, d = (y * sw + x) * 4; o[d] = a[s]; o[d + 1] = a[s + 1]; o[d + 2] = a[s + 2]; o[d + 3] = 15360; } return o; })()), sw, sh, THREE.RGBAFormat, THREE.HalfFloatType); lo.mapping = THREE.EquirectangularReflectionMapping; lo.minFilter = lo.magFilter = THREE.LinearFilter; lo.needsUpdate = true;
  const skyT = tex('sky.webp', true, false, { wrapS: THREE.RepeatWrapping, generateMipmaps: false, minFilter: THREE.LinearFilter });
  const skyM = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, uniforms: { t: { value: skyT }, k: { value: man.skyScale }, uDay: S.uDay, eve: { value: 0 }, sd: { value: sunDir } }, vertexShader: 'varying vec3 d; void main(){ d=position; vec4 p=projectionMatrix*mat4(mat3(viewMatrix))*vec4(position,1.); gl_Position=p.xyww; }',
    fragmentShader: `varying vec3 d; uniform sampler2D t; uniform float k,eve; uniform vec3 uDay,sd; void main(){ vec3 n=normalize(d); float u=atan(n.z,n.x)/6.2831853+.5, v=acos(clamp(n.y,-1.,1.))/3.14159265; vec3 c=textureLod(t,vec2(u,1.-min(v/.5595,.995)),0.).rgb*k; vec3 haze=vec3(.62,.70,.82); c=mix(c,haze*1.05,smoothstep(.06,-.02,n.y));
      float g=pow(clamp(1.-n.y,0.,1.),3.); vec3 dusk=mix(vec3(.010,.018,.050),vec3(.10,.075,.10),g)+vec3(.35,.13,.03)*pow(clamp(1.-abs(n.y-.0)*2.6,0.,1.),4.)*pow(clamp(dot(normalize(n.xz+vec2(1e-3,2e-3)),normalize(vec2(-.8,.25)))*.5+.5,0.,1.),3.); float l=dot(c,vec3(.33)); gl_FragColor=vec4(mix(c,dusk*(.75+.35*l),eve),1.); }` });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 48, 32), skyM); sky.frustumCulled = false; sky.renderOrder = -1; scene.add(sky);
  const pm = new THREE.PMREMGenerator(renderer); const skyEnv = pm.fromEquirectangular(lo).texture;
  const eveSc = new THREE.Scene(); { const m = skyM.clone(); m.uniforms.t.value = skyT; m.uniforms.eve.value = 1; m.uniforms.k.value = man.skyScale; eveSc.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), m)); }

  const sun = new THREE.DirectionalLight(new THREE.Color(...man.sunC), man.sunE); sun.position.copy(sunDir).multiplyScalar(50); scene.add(sun);

  /* rooms for reflections */
  const rooms = {}; const inv = new THREE.Matrix3().setFromMatrix4(home.matrixWorld).transpose(), fwd = new THREE.Matrix3().setFromMatrix4(home.matrixWorld);
  for (const r of man.rooms) { const ey = 1.5, cx = (r.lo[0] + r.hi[0]) / 2, cy = (r.lo[1] + r.hi[1]) / 2, c = H(r.name === 'kitchen' ? 1.45 : cx, cy, ey); const L = new THREE.Vector3(r.lo[0], Math.max(r.lo[2], .2), -r.hi[1]), T = new THREE.Vector3(r.hi[0], r.hi[2] - .3, -r.lo[1]); const o = new THREE.Vector3(r.name === 'kitchen' ? 1.45 : cx, ey, -cy); rooms[r.name] = { p: c, lo: L.sub(o), hi: T.sub(o), inv, fwd, mats: [], name: r.name }; if (['kitchen', 'dining', 'living'].includes(r.name)) { rooms[r.name].lo.z = -11.3 - o.z; rooms[r.name].hi.z = -.2 - o.z; } }
  const outside = { mats: [] };

  /* materials */
  const matCache = {}, THIN = { Curtain_Linen: [.55, .05], Shade_Linen: [.35, .03], Leaf_Olive: [.5, .012] };
  function material(c) {
    const kind = c.set === 'v' || c.set === 'door' ? 'v' : c.set === 'dl' ? 'dl' : 'lm', key = [c.mat, c.set === 'door' ? 'v' : c.set, c.room || 'out', kind === 'dl' ? c.name : ''].join('|'); if (matCache[key]) return matCache[key];
    const d = man.mats[c.mat] || { col: [.3, .3, .3], rough: .7, metal: 0 }, m = new THREE.MeshStandardMaterial({ roughness: d.rough >= 0 ? d.rough : 1, metalness: d.metal || 0 }), o = { rough: d.rough, metal: d.metal, ...(kind === 'dl' ? { ...LM.dl, open: doorG[c.name.slice(5)].open } : kind === 'lm' ? LM[c.set] : { scale: new THREE.Vector2(SC.day, SC.lamp) }) };
    if (d.tex) {
      m.map = tex(`t_${d.tex}_d.webp`, true); m.color.setRGB(...d.mul); o.con = d.con; o.mean = d.mean; if (d.tex === 'art') { m.color.set(0xffffff); o.con = 1; }
      if (d.ns && !(LOW && d.ns < .5)) { m.normalMap = tex(`t_${d.tex}_n.webp`, false); m.normalScale.set(d.ns, d.ns); o.nr = 1; } else if (d.rough < 0) { m.normalMap = tex(`t_${d.tex}_n.webp`, false); m.normalScale.set(0, 0); o.nr = 1; }
      if (['Grass', 'Mulch', 'Soil', 'Road_Murram', 'Gravel_Path', 'Paving_Concrete'].includes(c.mat)) o.macro = 1;
    } else m.color.setRGB(...d.col);
    if (THIN[c.mat]) { m.side = THREE.DoubleSide; o.thin = THIN[c.mat]; }
    if (/^(Linen|Velvet|Knit|Fabric|Curtain|Rug)_/.test(c.mat)) o.cloth = /Velvet/.test(c.mat) ? 1.1 : .45;
    if (c.room) { o.box = rooms[c.room]; rooms[c.room].mats.push(m); } else outside.mats.push(m);
    m.envMap = skyEnv; patch(m, kind, o); return matCache[key] = m;
  }
  /* light sources you can see: brightness is what the eye should read, so it follows the exposure */
  const glow = { Bulb: [2.6, 1, .80, .56], Downlight: [2.2, 1, .87, .70], Light_Warm: [1.5, 1, .85, .66], Lamp_Glow: [2.6, 1, .80, .57], Lamp_Glow_Garden: [2.2, 1, .80, .57], Display_Glow: [1., .3, .8, 1] }, glowM = {};
  for (const k in glow) { const m = glowM[k] = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false }); const [a, r, g, b] = glow[k]; m.userData.on = new THREE.Color(r, g, b).multiplyScalar(a); m.userData.off = k === 'Display_Glow' ? m.userData.on : new THREE.Color(.30, .29, .27); }
  const glassMat = room => { const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { env: { value: skyEnv }, lod: { value: 5 }, k: { value: 1 }, dim: { value: 1 } }, vertexShader: 'varying vec3 w,n; void main(){ vec4 p=modelMatrix*vec4(position,1.); w=p.xyz; n=mat3(modelMatrix)*normal; gl_Position=projectionMatrix*viewMatrix*p; }', fragmentShader: 'varying vec3 w,n; uniform samplerCube env; uniform float k; void main(){ vec3 v=normalize(w-cameraPosition),N=normalize(n); float c=abs(dot(v,N)); float F=.045+.955*pow(clamp(1.-c,0.,1.),5.); if(dot(v,N)>0.) N=-N; vec3 r=reflect(v,N); vec3 t1=normalize(cross(r,vec3(.13,.97,.21))),t2=cross(r,t1); vec3 e=vec3(0.); for(int i=0;i<9;i++){ float a=float(i)*2.4,q=sqrt((float(i)+.5)/9.)*.016; e+=min(textureLod(env,r+(t1*cos(a)+t2*sin(a))*q,1.).rgb,vec3(40.)); } e/=9.; e=min(e,vec3(40.)); if(!(e.r+e.g+e.b<1e4)) e=vec3(0.); gl_FragColor=vec4(e*F*k,clamp(F+.035,0.,1.)); }', blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }); return m; };
  const glass = glassMat();

  /* geometry */
  function build(c, buf) {
    const g = new THREE.BufferGeometry(), n = c.nv, p = new Uint16Array(buf, c.p, n * 4), P = new Float32Array(n * 3), lo = c.ql || c.lo, hi = c.qh || c.hi, s = [0, 1, 2].map(i => (hi[i] - lo[i]) / 65535);
    for (let i = 0; i < n; i++) { P[i * 3] = lo[0] + p[i * 4] * s[0]; P[i * 3 + 1] = lo[1] + p[i * 4 + 1] * s[1]; P[i * 3 + 2] = lo[2] + p[i * 4 + 2] * s[2]; }
    g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(new Int8Array(buf, c.n, n * 4), 4), 3, 0, true));
    let uv = new Float32Array(buf.slice(c.uv, c.uv + n * 8)); const d = man.mats[c.mat]; if (d && d.tex && d.tex !== 'art') { for (let i = 0; i < n; i++) { const a = uv[i * 2] / d.rep, b = uv[i * 2 + 1] / d.rep; if (d.rot) { uv[i * 2] = b; uv[i * 2 + 1] = a; } else { uv[i * 2] = a; uv[i * 2 + 1] = b; } } }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); if (c.uv2 !== undefined) g.setAttribute('luv', new THREE.BufferAttribute(new Uint16Array(buf, c.uv2, n * 2), 2, true));
    for (const [k, a] of [['day', 'aDay'], ['lamp', 'aLamp']]) if (c[k] !== undefined) g.setAttribute(a, new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(new Uint8Array(buf, c[k], n * 4), 4), 3, 0, true));
    if (c.ao !== undefined) g.setAttribute('aAO', new THREE.BufferAttribute(new Uint8Array(buf, c.ao, n), 1, true));
    g.setIndex(new THREE.BufferAttribute(c.i32 ? new Uint32Array(buf, c.i, c.ni) : new Uint16Array(buf, c.i, c.ni), 1)); g.boundingBox = new THREE.Box3(V3(c.lo), V3(c.hi)); g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere()); return g;
  }
  const solids = [], doorG = {}, mirrors = [];   // mirrors: true reflections while you stand in front of one
  for (const d of man.doors) { const o = new THREE.Group(); o.position.set(d.hinge[0], 0, -d.hinge[1]); home.add(o); doorG[d.name] = { ...d, o, a: 0, t: 0, open: { value: 0 } }; } scene.add(home);
  for (const c of man.chunks) {
    const g = build(c, geo), door = c.name.startsWith('door_') && doorG[c.name.slice(5)], m = new THREE.Mesh(g, c.set === 'glass' ? glass : c.set === 'glow' ? glowM[c.mat] : material(c)); m.userData = { mat: c.mat, set: c.set, name: c.name }; if (c.set === 'glass') m.renderOrder = 5;
    if (c.mat === 'Mirror' && !LOW) mirrors.push(m);
    if (door) door.o.add(m); else { m.matrixAutoUpdate = false; scene.add(m); }
    if (c.set !== 'glow' && !door && !/^(Curtain|Leaf|Twig|Book|Paper|Velvet|Knit|Linen_Stripe|Metal_Br|Art)/.test(c.mat)) solids.push(m);
  }
  for (const c of man.props || []) { const g = build(c, qgeo), mt = new THREE.MeshStandardMaterial({ map: tex(c.tex, true, true), roughness: c.rough, envMap: skyEnv, side: c.alpha ? THREE.DoubleSide : THREE.FrontSide, alphaTest: c.alpha ? .45 : 0 }); rooms[c.room].mats.push(mt); patch(mt, 'prop', { box: rooms[c.room] }); const o = new THREE.Mesh(g, mt); o.userData = { set: 'prop', leaf: c.alpha, kind: c.alpha ? 'prop' : undefined }; home.add(o); }
  step('Hanging the lights');

  /* plants */
  let matLawn = null; const PL = [], leafU = { scale: LM.gd.scale };
  const cellOf = 9, far = { tree: 400, shrub: 48, small: 17 }, NEAR = [];
  const depthLeaf = {};
  for (const k in man.inst) {
    const sp = man.plants[k], list = man.inst[k], lt = tex(`p_${sp.tex}.webp`, true, false, { anisotropy: 4 }); const leafMat = patch(new THREE.MeshStandardMaterial({ map: lt, roughness: .62, side: THREE.DoubleSide, alphaToCoverage: true, transparent: false, envMap: skyEnv, envMapIntensity: .5 }), 'leaf', { scale: leafU.scale, a2c: 1, sway: sp.kind === 'tree' ? .035 : .012, side: sp.near && !LOW ? -1 : 0, fade: sp.kind === 'small' ? 17 : 0 }); outside.mats.push(leafMat);
    const parts = [[build(sp.leaf, pgeo), leafMat, 1]]; if (sp.bark) { const bm = patch(new THREE.MeshStandardMaterial({ map: tex(`p_${sp.btex}_bark.webp`, true, true), roughness: .92, envMap: skyEnv, envMapIntensity: .4 }), 'leaf', { scale: leafU.scale, sway: sp.kind === 'tree' ? .035 : .012, side: sp.near && !LOW ? -1 : 0 }); const bg = build(sp.bark, pgeo); bg.setAttribute('aAO', new THREE.BufferAttribute(new Uint8Array(sp.bark.nv).fill(190), 1, true)); parts.push([bg, bm, 0]); }
    const tint = (g, j, i) => { const h = Math.sin(i[0] * 12.9898 + i[2] * 78.233) * 43758.5453, r = h - Math.floor(h), r2 = (r * 97.3) % 1, v = .86 + r * .3; if (k.startsWith('lucida')) g.attributes.iTint.setXYZW(j, v * .84, v * 1.02, v * .62, 1); else g.attributes.iTint.setXYZW(j, v * (1 + r2 * .08), v, v * (.92 + r2 * .1), 1); };
    if (sp.near && !LOW) { const g = build(sp.near, pgeo), mt = patch(new THREE.MeshStandardMaterial({ map: tex(`p_${sp.ntex}.webp`, true, true, { anisotropy: 4 }), roughness: .55, side: THREE.DoubleSide, alphaToCoverage: true, envMap: skyEnv, envMapIntensity: .5 }), 'leaf', { scale: leafU.scale, a2c: 1, sway: .012, side: 1 }); outside.mats.push(mt); g.setAttribute('iTint', new THREE.InstancedBufferAttribute(new Float32Array(list.length * 4), 4)); const im = new THREE.InstancedMesh(g, mt, list.length); im.count = 0; im.visible = false; im.frustumCulled = false; im.userData = { kind: 'near', leaf: 1 }; scene.add(im); NEAR.push({ im, tint, list: list.map(i => ({ i, c: new THREE.Vector3(i[0], i[1] + .5, i[2]), r: Math.max(i[4], .5), M: new THREE.Matrix4() })), sig: '' }); }
    const cells = {}; for (const i of list) { const cs = sp.kind === 'tree' ? 14 : cellOf, key = Math.floor(i[0] / cs) + ',' + Math.floor(i[2] / cs); (cells[key] = cells[key] || []).push(i); }
    for (const ck in cells) { const L = cells[ck]; for (const [g0, mt, isLeaf] of parts) {
      const g = g0.clone(); g.setAttribute('iTint', new THREE.InstancedBufferAttribute(new Float32Array(L.length * 4), 4)); const im = new THREE.InstancedMesh(g, mt, L.length), M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
      L.forEach((i, j) => { const h = Math.sin(i[0] * 12.9898 + i[2] * 78.233) * 43758.5453, r = h - Math.floor(h), r2 = (r * 97.3) % 1; e.set((r - .5) * .1, i[3], (r2 - .5) * .1); q.setFromEuler(e); M.compose(new THREE.Vector3(i[0], i[1], i[2]), q, new THREE.Vector3(i[4], i[5], i[4])); im.setMatrixAt(j, M); if (isLeaf) { if (sp.near && !LOW) NEAR[NEAR.length - 1].list.find(q => q.i === i).M.copy(M); tint(g, j, i); } else g.attributes.iTint.setXYZW(j, 1, 1, 1, 0); });
      im.computeBoundingSphere(); im.userData = { split: isLeaf ? 0 : sp.split, kind: sp.kind, leaf: isLeaf, far: far[sp.kind], c: im.boundingSphere.center.clone(), r: im.boundingSphere.radius }; scene.add(im); PL.push(im); } }
    await 0;
  }
  /* lawn: small tufts of grass, thick beside paths and beds */
  for (const k in man.lawn || {}) {
    const sp = man.plants[k], a = new Float32Array(pgeo.slice(man.lawn[k].o, man.lawn[k].o + man.lawn[k].n * 20)), g0 = build(sp.leaf, pgeo), cells = {}, F = LOW ? 8 : 15; const mt = matLawn = matLawn || patch(new THREE.MeshStandardMaterial({ map: tex('p_lawn.webp', true, true), roughness: .8, side: THREE.DoubleSide, envMap: skyEnv, envMapIntensity: .4 }), 'leaf', { scale: leafU.scale, sway: .05, fade: F }); outside.mats.push(mt);
    for (let i = 0; i < man.lawn[k].n; i += LOW ? 3 : 1) { const key = Math.floor(a[i * 5] / 6) + ',' + Math.floor(a[i * 5 + 2] / 6); (cells[key] = cells[key] || []).push(i * 5); }
    for (const ck in cells) { const L = cells[ck], g = g0.clone(), t = new Float32Array(L.length * 4), im = new THREE.InstancedMesh(g, mt, L.length), M = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
      L.forEach((o, j) => { const s = a[o + 4], h = Math.sin(a[o] * 41.3 + a[o + 2] * 17.7) * 9731.7, r = h - Math.floor(h); q.setFromAxisAngle(up, a[o + 3]); M.compose(new THREE.Vector3(a[o], a[o + 1], a[o + 2]), q, new THREE.Vector3(s, s, s)); im.setMatrixAt(j, M); t.set([.82 + r * .36, .86 + r * .26, .8 + r * .2, 1], j * 4); });
      g.setAttribute('iTint', new THREE.InstancedBufferAttribute(t, 4)); im.computeBoundingSphere(); im.userData = { kind: 'small', leaf: true, far: F, c: im.boundingSphere.center.clone(), r: im.boundingSphere.radius }; scene.add(im); PL.push(im); }
  }
  /* which shrubs are close enough to show every leaf */
  const vd3 = new THREE.Vector3(); function closeUp() { const R = S.uNr.value; if (!R) return; cam.getWorldDirection(vd3); for (const n of NEAR) { const L = [], c = cam.position; let sig = ''; n.list.forEach((q, j) => { const dx = q.c.x - c.x, dy = q.c.y - c.y, dz = q.c.z - c.z, d = Math.hypot(dx, dy, dz); if (d < R + 1 && (d < 1.6 || (dx * vd3.x + dy * vd3.y + dz * vd3.z) / d > .25)) { L.push(q); sig += j + ','; } }); if (sig === n.sig) continue; n.sig = sig; L.forEach((q, j) => { n.im.setMatrixAt(j, q.M); n.tint(n.im.geometry, j, q.i); }); n.im.count = L.length; n.im.visible = L.length > 0; n.im.instanceMatrix.needsUpdate = true; n.im.geometry.attributes.iTint.needsUpdate = true; } }

  /* sun shadows: two pictures taken from the sun, one close around the home, one for the whole site */
  const shScene = (() => { const mk = (map, inst) => new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, map, alphaTest: map ? .4 : 0 }); const plain = mk(null); return { plain, leaf: {} , mk }; })();
  function shadowCam(center, half, depth, size) { const c = new THREE.OrthographicCamera(-half[0], half[0], half[1], -half[1], 0, depth); c.position.copy(center).addScaledVector(sunDir, depth * .5); c.up.set(0, 1, 0); c.lookAt(center); c.updateMatrixWorld(true); c.updateProjectionMatrix(); const rt = new THREE.WebGLRenderTarget(size, size, { depthTexture: new THREE.DepthTexture(size, size, THREE.UnsignedIntType), minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); rt.depthTexture.compareFunction = THREE.LessEqualCompare; rt.depthTexture.minFilter = rt.depthTexture.magFilter = THREE.LinearFilter; return { c, rt }; }
  const sz = Math.min(LOW ? 2048 : 4096, renderer.capabilities.maxTextureSize); const hc = H(3.6, 5.2, 1.6), sh0 = shadowCam(hc, [8.6, 8.6], 60, sz), sh1 = shadowCam(new THREE.Vector3(0, 4, 0), [36, 30], 110, sz);
  const bias = new THREE.Matrix4().set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1);
  for (const [k, s] of [['uM0', sh0], ['uM1', sh1]]) S[k].value.multiplyMatrices(bias, new THREE.Matrix4().multiplyMatrices(s.c.projectionMatrix, s.c.matrixWorldInverse)); S.uSh0.value = sh0.rt.depthTexture; S.uSh1.value = sh1.rt.depthTexture; S.uTexel.value.set(.022 / 17.2, .05 / 66, .0004, .0005);
  function shadows(which = [sh0, sh1]) {
    const sw = [], hid = []; scene.traverse(o => { if (!o.isMesh) return; const u = o.userData; if (o === sky || u.set === 'glass' || u.set === 'glow' || !o.visible && !u.kind) { if (o.visible) { hid.push(o); o.visible = false; } return; }
      if (u.kind === 'small' || u.kind === 'near') { hid.push(o); u.v = o.visible; o.visible = false; return; } sw.push([o, o.material, o.visible]); o.visible = true; if (u.kind && u.leaf && u.kind !== 'prop') { const t = o.material.map; o.material = shScene.leaf[t.uuid] = shScene.leaf[t.uuid] || shScene.mk(t); } else o.material = shScene.plain; });
    for (const s of which) { renderer.setRenderTarget(s.rt); renderer.clear(); renderer.render(scene, s.c); } renderer.setRenderTarget(null); for (const [o, m, v] of sw) { o.material = m; o.visible = v; } for (const o of hid) o.visible = o.userData.v ?? true;
  }

  /* reflections, photographed from the middle of each room once the light is right */
  const cubeRT = new THREE.WebGLCubeRenderTarget(LOW ? 128 : 256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }), cubeCam = new THREE.CubeCamera(.05, 200, cubeRT); scene.add(cubeCam); let eveEnv = null;
  function probes() {
    const nr = S.uNr.value; S.uNr.value = 0; for (const n of NEAR) n.im.visible = false;
    const env = state.evening ? (eveEnv = eveEnv || pm.fromScene(eveSc, 0, .1, 100).texture) : skyEnv; for (const m of outside.mats) m.envMap = env; glass.visible = true; const g = glass.uniforms; g.k.value = 1;
    for (const n in rooms) for (const m of rooms[n].mats) m.envMap = env;
    for (const n in rooms) { const r = rooms[n]; if (!r.mats.length) continue; cubeCam.position.copy(r.p); cubeCam.update(renderer, scene); const old = r.env; r.env = pm.fromCubemap(cubeRT.texture); r.env.texture.name = n; for (const m of r.mats) m.envMap = r.env.texture; old && old.dispose(); }
    outside.env = env; S.uNr.value = nr; for (const n of NEAR) { n.im.visible = n.im.count > 0; }
  }
  S.uNr.value = LOW ? 0 : 5.2; window.K.probes = probes; window.K.shadows = shadows;

  /* post */
  const comp = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: LOW ? 2 : 4 })); comp.addPass(new RenderPass(scene, cam)); const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), .16, .7, 1.0); comp.addPass(bloom);
  const fin = new ShaderPass({ uniforms: { tDiffuse: { value: null }, ex: { value: 1 }, px: { value: new THREE.Vector2() }, warm: { value: new THREE.Vector3(1, 1, 1) }, fade: { value: 0 } }, vertexShader: 'varying vec2 v; void main(){ v=uv; gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader: `varying vec2 v; uniform sampler2D tDiffuse; uniform float ex,fade; uniform vec2 px; uniform vec3 warm;
    vec3 agx(vec3 c){ const mat3 A=mat3(.856627153315983,.137318972929847,.11189821299995,.0951212405381588,.761241990602591,.0767994186031903,.0482516061458583,.101439036467562,.811302368396859); const mat3 B=mat3(1.1271005818144368,-.1413297634984383,-.14132976349843826,-.11060664309660323,1.157823702216272,-.11060664309660294,-.016493938717834573,-.016493938717834257,1.2519364065950405);
      const mat3 R=mat3(.6274,.0691,.0164,.3293,.9195,.0880,.0433,.0113,.8956), Ri=mat3(1.6605,-.1246,-.0182,-.5876,1.1329,-.1006,-.0728,-.0083,1.1187); c=A*(R*c); c=clamp((log2(max(c,1e-10))+12.47393)/16.5,0.,1.); vec3 x=c,x2=x*x,x4=x2*x2; c=15.5*x4*x2-40.14*x4*x+31.96*x4-6.868*x2*x+.4298*x2+.1191*x-.00232;
      float l=dot(c,vec3(.2126,.7152,.0722)); c=pow(max(c,0.),vec3(1.16)); c=l+(c-l)*1.12; c=B*c; c=pow(max(c,0.),vec3(2.2)); return clamp(Ri*c,0.,1.); }
    float h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
    void main(){ vec3 c=texture2D(tDiffuse,v).rgb; vec3 b=(texture2D(tDiffuse,v+vec2(px.x,0.)).rgb+texture2D(tDiffuse,v-vec2(px.x,0.)).rgb+texture2D(tDiffuse,v+vec2(0.,px.y)).rgb+texture2D(tDiffuse,v-vec2(0.,px.y)).rgb)*.25; vec3 lc=min(c,vec3(4.)),lb=min(b,vec3(4.)); c=max(c+(lc-lb)*.22,0.); vec2 q=v-.5; c*=ex*warm*(1.-dot(q,q)*.38); c=agx(c); c=mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c)); c+=(h(gl_FragCoord.xy)-.5)/255.*1.6; gl_FragColor=vec4(c*(1.-fade),1.); }` }); comp.addPass(fin); window.K.fin = fin; window.K.bloom = bloom;
  function size() { const w = innerWidth, h = innerHeight; renderer.setPixelRatio(Math.min(devicePixelRatio, state.q)); renderer.setSize(w, h); comp.setPixelRatio(renderer.getPixelRatio()); comp.setSize(w, h); cam.aspect = w / h; cam.fov = w < h ? 82 : 66; cam.updateProjectionMatrix(); fin.uniforms.px.value.set(1 / (w * renderer.getPixelRatio()), 1 / (h * renderer.getPixelRatio())); } addEventListener('resize', size); size();

  /* mirrors */
  const mrt = mirrors.length ? new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 2 }) : null, mcam = new THREE.PerspectiveCamera(), mtx = new THREE.Matrix4(), mirM = mrt && new THREE.ShaderMaterial({ uniforms: { t: { value: mrt.texture }, m: { value: mtx } }, vertexShader: 'uniform mat4 m; varying vec4 u; void main(){ vec4 w=modelMatrix*vec4(position,1.); u=m*w; gl_Position=projectionMatrix*viewMatrix*w; }', fragmentShader: 'uniform sampler2D t; varying vec4 u; void main(){ gl_FragColor=vec4(texture2DProj(t,u).rgb*vec3(.90,.93,.915),1.); }' });
  for (const m of mirrors) { const g = m.geometry, P = g.attributes.position, I = g.index.array, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), best = {}; for (let i = 0; i < I.length; i += 3) { a.fromBufferAttribute(P, I[i]); b.fromBufferAttribute(P, I[i + 1]).sub(a); c.fromBufferAttribute(P, I[i + 2]).sub(a); b.cross(c); const s = b.length(); if (s < 1e-9) continue; b.divideScalar(s); const k = b.toArray().map(v => v.toFixed(1)).join(); const q = best[k] = best[k] || { s: 0, n: b.clone(), p: a.clone() }; q.s += s; } const F = Object.values(best).sort((x, y) => y.s - x.s).slice(0, 2); m.userData.faces = F; }   // the large faces; the one turned towards you is the mirror
  const mv = new THREE.Vector3(), mt = new THREE.Vector3(), mq = new THREE.Vector4(), mpl = new THREE.Plane(), mfr = new THREE.Frustum(), mpv = new THREE.Matrix4();
  function mirrorPass() { let hit = null, hf = null, bd = 6; if (!mrt || state.lite) return null; mfr.setFromProjectionMatrix(mpv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); for (const m of mirrors) { if (!mfr.intersectsBox(m.geometry.boundingBox)) continue; m.geometry.boundingBox.getCenter(mv); const d = mv.distanceTo(cam.position); if (d > bd) continue; for (const f of m.userData.faces) if (mt.subVectors(cam.position, f.p).dot(f.n) > .02) { hit = m; hf = f; bd = d; break; } }
    if (!hit) return null; const n = hf.n, p = hf.p, refl = v => v.addScaledVector(n, -2 * (v.dot(n) - p.dot(n))); const W = Math.round(renderer.domElement.width * .75), HH = Math.round(renderer.domElement.height * .75); if (mrt.width !== W || mrt.height !== HH) mrt.setSize(W, HH);
    refl(mcam.position.copy(cam.position)); cam.getWorldDirection(mt).add(cam.position); refl(mt); mcam.up.set(0, 1, 0).applyQuaternion(cam.quaternion).reflect(n); mcam.lookAt(mt); mcam.near = cam.near; mcam.far = cam.far; mcam.updateMatrixWorld(); mcam.projectionMatrix.copy(cam.projectionMatrix);
    mtx.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(mcam.projectionMatrix).multiply(mcam.matrixWorldInverse);
    mpl.setFromNormalAndCoplanarPoint(n, p).applyMatrix4(mcam.matrixWorldInverse); mq.set(mpl.normal.x, mpl.normal.y, mpl.normal.z, mpl.constant); const e = mcam.projectionMatrix.elements, qx = (Math.sign(mq.x) + e[8]) / e[0], qy = (Math.sign(mq.y) + e[9]) / e[5], qw = (1 + e[10]) / e[14]; mq.multiplyScalar(2 / (mq.x * qx + mq.y * qy - mq.z + mq.w * qw)); e[2] = mq.x; e[6] = mq.y; e[10] = mq.z + 1 - .002; e[14] = mq.w; mcam.projectionMatrixInverse.copy(mcam.projectionMatrix).invert();
    hit.visible = false; const o = renderer.getRenderTarget(); renderer.setRenderTarget(mrt); renderer.clear(); renderer.render(scene, mcam); renderer.setRenderTarget(o); hit.visible = true; const old = hit.material; hit.material = mirM; return () => { hit.material = old; }; }

  /* walking */
  const cg = []; for (const m of solids) { if (/^(Metal_Black|Timber_Natural)$/.test(m.userData.mat) && m.geometry.index.count > 90000) { } cg.push(m.geometry); }
  const col = (() => { let nv = 0, ni = 0; for (const g of cg) { nv += g.attributes.position.count; ni += g.index.count; } const P = new Float32Array(nv * 3), I = new Uint32Array(ni); let a = 0, b = 0; for (const g of cg) { P.set(g.attributes.position.array, a * 3); const x = g.index.array; for (let i = 0; i < x.length; i++) I[b + i] = x[i] + a; a += g.attributes.position.count; b += x.length; } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setIndex(new THREE.BufferAttribute(I, 1)); return new MeshBVH(g, { maxLeafTris: 12, maxDepth: 60 }); })();
  const pos = new THREE.Vector3(), R = .2, EYE = 1.62; let yaw = 0, pitch = 0, vy = 0, eyeY = 0; const ray = new THREE.Ray(), DOWN = new THREE.Vector3(0, -1, 0);
  const ground = (p, up = .5, dn = 3) => { ray.origin.set(p.x, p.y + up, p.z); ray.direction.copy(DOWN); const h = col.raycastFirst(ray, THREE.DoubleSide, 0, up + dn); return h ? h.point.y : null; };
  const seg = new THREE.Line3(), tb = new THREE.Box3(), t1 = new THREE.Vector3(), t2 = new THREE.Vector3(), push = new THREE.Vector3();
  function resolve(p) { // keep a person-sized capsule out of walls, furniture and doors
    for (let k = 0; k < 3; k++) { seg.start.set(p.x, p.y + .55, p.z); seg.end.set(p.x, p.y + 1.6, p.z); tb.makeEmpty(); tb.expandByPoint(seg.start); tb.expandByPoint(seg.end); tb.expandByScalar(R); let hit = false;
      col.shapecast({ intersectsBounds: b => b.intersectsBox(tb), intersectsTriangle: tri => { const d = tri.closestPointToSegment(seg, t1, t2); if (d < R) { push.subVectors(t2, t1); push.y = 0; const l = push.length(); if (l > 1e-5) { push.multiplyScalar((R - d) / l); seg.start.add(push); seg.end.add(push); hit = true; } } } }); p.x = seg.start.x; p.z = seg.start.z;
      for (const n in doorG) { const d = doorG[n], q = d.o.worldToLocal(t1.copy(p)); if (q.y > 2.4 || q.y < -1.5) continue; const lx = d.hi[0] - d.lo[0] > d.hi[1] - d.lo[1], cx = lx ? Math.max(d.lo[0], Math.min(d.hi[0], q.x)) : Math.max(-.03, Math.min(.03, q.x)), cz = lx ? Math.max(-.03, Math.min(.03, q.z)) : Math.max(-d.hi[1], Math.min(-d.lo[1], q.z)), dx = q.x - cx, dz = q.z - cz, l = Math.hypot(dx, dz); if (l < R && l > 1e-5) { q.x += dx / l * (R - l); q.z += dz / l * (R - l); q.y = 0; const w = d.o.localToWorld(q); p.x = w.x; p.z = w.z; hit = true; } }
      if (!hit) break; } }
  const inHome = p => { const q = home.worldToLocal(t1.copy(p)); const x = q.x, y = -q.z; return q.y > -.6 && q.y < 4.2 && ((x > .1 && x < 3.6 && y > .1 && y < 11.25) || (x > 3.4 && x < 7.05 && y > 1 && y < 12)); };
  const VIEWS = { 'Front path': 'front', 'Front door': [[2.75, -1.15], [2.2, 2, 1.45]], 'Garden steps': 'steps', 'Kitchen': [[3.05, 4.5], [1.0, 1.2, 1.35]], 'Dining': [[3.05, 3.7], [1.5, 7.6, 1.3]], 'Living room': [[1.15, 7.3], [2.75, 11.0, 1.3]], 'Front bedroom': [[4.2, 4.05], [6.4, 1.9, 1.15]], 'Garden bedroom': [[4.15, 9.0], [6.4, 11.3, 1.15]], 'Bathroom': [[4.95, 7.62], [6.4, 6.95, 1.4]], 'Garden terrace': [[3.1, 13.5], [1.5, 11.3, 1.5]] };
  function go(n) { const v = VIEWS[n]; let a, b; if (v === 'front') { a = new THREE.Vector3(-20.6, 2.75, .4); b = new THREE.Vector3(-17, 2.95, -1.9); } else if (v === 'steps') { a = new THREE.Vector3(-16.4, 2.7, 3.75); b = new THREE.Vector3(-8, 4.15, 3.0); } else { a = H(v[0][0], v[0][1], 1.6); b = H(...v[1]); } pos.copy(a); const g = ground(pos, .3, 5); pos.y = g ?? pos.y - 1.6; resolve(pos); eyeY = pos.y; vy = 0; const e = t1.set(pos.x, pos.y + EYE, pos.z); const d = b.clone().sub(e); yaw = Math.atan2(-d.x, -d.z); pitch = Math.atan2(d.y, Math.hypot(d.x, d.z)); state.ev = null; } window.K.go = go; window.K.pos = pos; window.K.look = (y, p) => { yaw = y; pitch = p; }; window.K.H = H; window.K.doors = doorG; window.K.near = () => near && near.name;
  const keys = {}; addEventListener('keydown', e => { if (e.repeat) return; keys[e.code] = 1; if (e.code === 'KeyE' || e.code === 'Space') use(); if (e.code === 'KeyL') lamps(!state.lamps); if (e.code === 'KeyN') time(!state.evening); if (e.code === 'KeyF') { state.show = !state.show; if (!state.show) $('#fps').textContent = ''; } if (/Arrow|Space/.test(e.code)) e.preventDefault(); }); addEventListener('keyup', e => keys[e.code] = 0); addEventListener('blur', () => { for (const k in keys) keys[k] = 0; });
  const el = renderer.domElement; let drag = null, moved = 0; const joy = { id: null, x: 0, y: 0, ox: 0, oy: 0 };
  el.addEventListener('pointerdown', e => { el.setPointerCapture(e.pointerId); if (TOUCH && e.clientX < innerWidth * .42 && e.clientY > innerHeight * .45 && joy.id === null) { joy.id = e.pointerId; joy.ox = e.clientX; joy.oy = e.clientY; const j = $('#joy'); j.style.left = e.clientX + 'px'; j.style.top = e.clientY + 'px'; j.classList.add('on'); return; } drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; moved = 0; });
  el.addEventListener('pointermove', e => { if (e.pointerId === joy.id) { joy.x = Math.max(-1, Math.min(1, (e.clientX - joy.ox) / 46)); joy.y = Math.max(-1, Math.min(1, (e.clientY - joy.oy) / 46)); $('#joy i').style.transform = `translate(${joy.x * 26}px,${joy.y * 26}px)`; return; } if (drag && e.pointerId === drag.id) { const k = TOUCH ? .0052 : .0034, dx = e.clientX - drag.x, dy = e.clientY - drag.y; yaw += dx * k; pitch = Math.max(-1.35, Math.min(1.35, pitch + dy * k)); moved += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY; } });
  const up = e => { if (e.pointerId === joy.id) { joy.id = null; joy.x = joy.y = 0; $('#joy').classList.remove('on'); return; } if (drag && e.pointerId === drag.id) { if (moved < 6) use(); drag = null; } }; el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  let near = null; function use() { if (!near) return; const o = near.t ? 0 : 1; near.t = o; if (near.pair) doorG[near.pair].t = o; }

  /* day, evening, lights */
  function apply() { const e = state.evening; S.uDay.value.setRGB(...(e ? [.022, .032, .062] : [1, 1, 1])); S.uSun.value = e ? 0 : 1; sun.intensity = e ? 0 : man.sunE; S.uLamp.value = state.lamps ? (e ? 1 : EX.dLamp) : 0; skyM.uniforms.eve.value = e ? 1 : 0; for (const k in glowM) { const on = k === 'Display_Glow' || (k === 'Lamp_Glow_Garden' ? e : state.lamps); glowM[k].color.copy(on ? glowM[k].userData.on : glowM[k].userData.off).multiplyScalar(1 / (/^Lamp_Glow/.test(k) ? (e ? EX.eOut : EX.dOut) : e ? EX.eIn : EX.dIn) * (on ? 1 : e ? .12 : 1)); } $('#t').textContent = e ? 'Daytime' : 'Evening'; $('#l').textContent = state.lamps ? 'Lights off' : 'Lights on'; $('#l').setAttribute('aria-pressed', state.lamps); probes(); state.ev = null; } window.K.apply = apply;
  let fade = 0, job = null; const soft = f => { if (job) return; job = f; }; function time(e) { soft(() => { state.evening = e; apply(); }); } function lamps(e) { soft(() => { state.lamps = e; apply(); }); } $('#t').onclick = () => time(!state.evening); $('#l').onclick = () => lamps(!state.lamps); window.K.time = e => { state.evening = e; apply(); }; window.K.lamps = e => { state.lamps = e; apply(); };
  const places = $('#places'); for (const n in VIEWS) { const b = document.createElement('button'); b.textContent = n; b.onclick = () => { soft(() => go(n)); places.classList.remove('open'); $('#p').setAttribute('aria-expanded', false); }; places.appendChild(b); } $('#p').onclick = () => { const o = places.classList.toggle('open'); $('#p').setAttribute('aria-expanded', o); };

  const target = () => { const i = inHome(cam.position); if (state.evening) return i ? EX.eIn : EX.eOut; return i ? EX.dIn : EX.dOut; };
  let last = performance.now(), frames = 0, fast = 0, ft = 0, slow = 0; const wish = new THREE.Vector3(), prev = new THREE.Vector3();
  function tick(now) {
    requestAnimationFrame(tick); const dt = Math.min(.05, (now - last) / 1000); const raw = now - last; last = now; S.uT.value = now / 1000;
    if (job) { fade = Math.min(1, fade + dt * 6); if (fade >= 1) { job(); job = null; } } else fade = Math.max(0, fade - dt * 3.5); fin.uniforms.fade.value = fade;
    const f = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0) - joy.y, r = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) + joy.x, tn = (keys.ArrowLeft ? 1 : 0) - (keys.ArrowRight ? 1 : 0); yaw += tn * dt * 1.7; const sp = (keys.ShiftLeft ? 3.4 : 1.7) * dt; wish.set(-Math.sin(yaw) * f + Math.cos(yaw) * r, 0, -Math.cos(yaw) * f - Math.sin(yaw) * r); if (wish.lengthSq() > 1) wish.normalize(); prev.copy(pos); const n = Math.max(1, Math.ceil(sp / .08)); for (let i = 0; i < n; i++) { pos.addScaledVector(wish, sp / n); resolve(pos); }
    const g = ground(pos); if (g !== null) { if (g > pos.y + .3) pos.copy(prev); else { if (g >= pos.y - .32) { pos.y = g; vy = 0; } else { vy += 9.8 * dt; pos.y = Math.max(g, pos.y - vy * dt); } } } else pos.copy(prev); eyeY += (pos.y - eyeY) * Math.min(1, dt * 12); cam.position.set(pos.x, eyeY + EYE, pos.z); cam.rotation.set(pitch, yaw, 0);
    near = null; let bd = 9; for (const k in doorG) { const d = doorG[k], q = d.o.localToWorld(t2.set((d.lo[0] + d.hi[0]) / 2, 1.2, -(d.lo[1] + d.hi[1]) / 2)); const l = Math.hypot(q.x - pos.x, q.z - pos.z); q.sub(cam.position).normalize(); const fx = -Math.sin(yaw) * q.x - Math.cos(yaw) * q.z; const sc = l * (1.9 - fx); if (l < 1.45 && fx > .3 && sc < bd) { bd = sc; near = d; } } $('#hint').classList.toggle('on', !!near && state.ready); if (near) $('#hint').textContent = (TOUCH ? 'Tap' : 'Click or press E') + (near.t ? ' to close the door' : ' to open the door');
    let ch = false; for (const k in doorG) { const d = doorG[k]; d.open.value = d.a * d.a * (3 - 2 * d.a); if (Math.abs(d.a - d.t) > .001) { d.a += (d.t - d.a) * Math.min(1, dt * 4); if (Math.abs(d.a - d.t) < .004) d.a = d.t; d.o.rotation.y = d.a * d.swing * Math.PI / 180; d.open.value = d.a * d.a * (3 - 2 * d.a); ch = true; } } if (ch && !state.evening) shadows([sh0]);
    const inn = inHome(cam.position); let bestR = null; if (inn) { let b = 1e9; for (const n in rooms) { const l = rooms[n].p.distanceToSquared(cam.position); if (rooms[n].env && l < b) { b = l; bestR = rooms[n]; } } } glass.uniforms.env.value = bestR ? bestR.env.texture : outside.env; glass.uniforms.k.value = 1;
    for (const m of PL) { const u = m.userData; const d = u.c.distanceTo(cam.position) - u.r; if (u.kind !== 'tree') m.visible = d < (u.leaf ? u.far : 13) * (inn && u.kind === 'small' ? .7 : 1) * (state.lite ? .6 / state.lite : 1); else if (!u.leaf) m.geometry.setDrawRange(0, d > 16 ? u.split : Infinity); }
    closeUp(); const T = target(); state.ev = state.ev === null ? T : state.ev * Math.pow(T / state.ev, Math.min(1, dt * 2.2)); fin.uniforms.ex.value = state.ev; fin.uniforms.warm.value.set(...(state.evening ? (inn ? [.95, 1, 1.13] : [.95, 1, 1.12]) : inn ? (state.lamps ? [.98, 1, 1.05] : [.99, 1, 1.04]) : [1.02, 1, .97])); bloom.threshold = 2.2 / state.ev; bloom.strength = state.evening ? .12 : .03;
    const done_ = mirrorPass(); comp.render(dt); done_ && done_(); frames++; ft += raw; if (ft > 1000) { state.fps = Math.round(frames * 1000 / ft); if (state.show || Q.has('fps')) $('#fps').textContent = state.fps + ' fps'; if (state.ready && !Q.has('hq')) { if (state.fps < 38) { fast = 0; if (++slow > 2) { slow = 0; if (state.q > 1) { state.q = Math.max(1, state.q - .25); size(); } else if (state.lite < 2) { state.lite++; S.uNr.value = 0; for (const n of NEAR) n.im.visible = false; } else if (state.q > .75) { state.q = .75; size(); } } } else { slow = 0; if (LOW && state.fps > 56 && !state.lite && state.q < 1.6 && ++fast > 4) { fast = 0; state.q += .2; size(); } } } frames = 0; ft = 0; }
  }
  /* wait for the pictures, then open */
  msg.textContent = 'Bringing in materials and light'; await new Promise(r => { const t = setInterval(() => { if (Object.values(texCache).every(t => t.image && (t.image.complete !== false))) { clearInterval(t); r(); } }, 60); setTimeout(() => { clearInterval(t); r(); }, 60000); });
  shadows(); apply(); go(Q.get('at') || 'Front path'); if (Q.has('evening')) { state.evening = true; apply(); } requestAnimationFrame(tick); state.ready = true; document.body.classList.add('ready'); setTimeout(() => $('#load').remove(), 900);
})().catch(e => { console.error(e); stop('Something went wrong while opening the walkthrough. Reload the page, or try a current Chrome, Edge, Safari or Firefox.'); });
