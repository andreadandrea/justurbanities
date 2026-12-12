// Pixel-art 3D diorama prototype (feasibility study, NOT wired into the game).
//
// Pipeline (see docs/PIXEL_ART_3D_FEASIBILITY.md):
//   1. 3D scene (merged static geometry, 1 draw call) -> low-res RT  (W/px x H/px, NEAREST, DepthTexture)
//   2. post pass at LOW resolution: depth outlines + fixed 32-colour OKLab palette (+ optional Bayer dither)
//   3. sprites (pixel-art characters from one atlas, ONE instanced draw call) drawn into the same low-res target,
//      depth-tested against the scene depth texture (so they hide behind buildings)
//   4. integer upscale blit to the canvas (NEAREST)
// `postFullRes: true` runs the palette pass at canvas resolution instead (the naive variant) to measure its cost.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const PALETTE_HEX = [
  "1d1a22", "3a3640", "5c5862", "85808a", "b4afb0", "e8e2d4", // greys / ink / paper
  "3b2a22", "5e4332", "8a6446", "b58b5e", // browns
  "7a3b2e", "a85a3f", "d08a5c", // terracotta
  "a8792a", "d4a843", "efd07a", // ochre
  "2b3a2a", "46603a", "6b8a47", "9bb36a", // greens
  "245559", "3d8a88", "7ec0b4", // teals
  "1f2a47", "2f4577", "4c70a8", "8fb0d8", // blues
  "4a3363", "8460a8", // purples
  "c98d66", "e3b389", "f4d3b4", // skin
];

const srgb2lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
function hex2rgb(h) {
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}
function toOklab([r, g, b]) {
  r = srgb2lin(r); g = srgb2lin(g); b = srgb2lin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

const POST_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tC; uniform sampler2D tD;
uniform vec2 res;          // size of the low-res RT in texels
uniform vec3 palLab[32]; uniform vec3 palS[32];
uniform float outl, dith, dthr;
varying vec2 vUv;
vec3 lin2s(vec3 c){ return mix(c*12.92, 1.055*pow(max(c,vec3(0.)), vec3(1./2.4))-0.055, step(0.0031308, c)); }
vec3 lab(vec3 c){
  float l=pow(max(0.4122214708*c.r+0.5363325363*c.g+0.0514459929*c.b,0.), 1./3.);
  float m=pow(max(0.2119034982*c.r+0.6806995451*c.g+0.1073969566*c.b,0.), 1./3.);
  float s=pow(max(0.0883024619*c.r+0.2817188376*c.g+0.6299787005*c.b,0.), 1./3.);
  return vec3(0.2104542553*l+0.793617785*m-0.0040720468*s, 1.9779984951*l-2.428592205*m+0.4505937099*s, 0.0259040371*l+0.7827717662*m-0.808675766*s);
}
float bayer(vec2 p){                                   // 4x4 ordered-dither threshold in (0,1), bit-interleave form
  vec2 q=mod(floor(p),4.); vec2 b0=mod(q,2.); vec2 b1=floor(q/2.);
  return (abs(b1.x-b1.y)*8. + b1.y*4. + abs(b0.x-b0.y)*2. + b0.y + .5)/16.; }
void main(){
  vec2 uv=(floor(vUv*res)+.5)/res;               // snap to the low-res texel centre (needed when sampled at full res)
  vec3 c=texture2D(tC, uv).rgb;                  // linear
  vec2 px=1./res;
  float d=texture2D(tD, uv).r;
  float n=min(min(texture2D(tD,uv+vec2(px.x,0.)).r, texture2D(tD,uv-vec2(px.x,0.)).r),
              min(texture2D(tD,uv+vec2(0.,px.y)).r, texture2D(tD,uv-vec2(0.,px.y)).r));
  if (outl>.5 && d-n>dthr) c*=0.32;              // darken the FAR pixel of a depth discontinuity
  vec3 L=lab(c);
  float b1=1e9,b2=1e9; int i1=0,i2=0;
  for(int i=0;i<32;i++){
    vec3 dd=L-palLab[i]; float e=dd.x*dd.x*1.25+dd.y*dd.y+dd.z*dd.z;
    if(e<b1){ b2=b1;i2=i1; b1=e;i1=i; } else if(e<b2){ b2=e;i2=i; }
  }
  vec3 o=palS[i1];
  if(dith>.5 && b2<1e8){ float t=sqrt(b1)/(sqrt(b1)+sqrt(b2)+1e-6); if(bayer(floor(uv*res))<t*0.9) o=palS[i2]; }
  gl_FragColor=vec4(o,1.);
}`;

const QUAD_VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;
const BLIT_FRAG = /* glsl */ `precision highp float; uniform sampler2D t; varying vec2 vUv; void main(){ gl_FragColor=vec4(texture2D(t,vUv).rgb,1.); }`;

const SPRITE_VERT = /* glsl */ `
attribute vec2 aFrame; uniform vec2 atlasCells; uniform float spriteWorld;
varying vec2 vUv; varying float vD;
void main(){
  vec4 base = modelViewMatrix * instanceMatrix * vec4(0.,0.,0.,1.);   // feet, view space
  vec4 mv = base + vec4(position.x*spriteWorld, position.y*spriteWorld, 0., 0.);
  vUv = vec2((aFrame.x+uv.x)/atlasCells.x, 1.0-(aFrame.y+1.0-uv.y)/atlasCells.y);
  vec4 probe = projectionMatrix * (base + vec4(0.,0.,0.9,0.));         // nudge towards the camera: feet sit ON the ground
  vD = probe.z*0.5+0.5;
  gl_Position = projectionMatrix * mv;
}`;
const SPRITE_FRAG = /* glsl */ `
precision highp float; uniform sampler2D tA; uniform sampler2D tD; uniform vec2 res;
varying vec2 vUv; varying float vD;
void main(){
  vec4 c=texture2D(tA,vUv); if(c.a<.5) discard;
  float sd=texture2D(tD, gl_FragCoord.xy/res).r; if(vD>sd+0.0015) discard;   // hidden behind scene geometry
  gl_FragColor=vec4(c.rgb,1.);
}`;

function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

function buildStatic(R) {
  const geos = [];
  const add = (g, hex, x, y, z) => {
    g.translate(x, y, z);
    const col = new THREE.Color().setHex(parseInt(hex, 16), THREE.SRGBColorSpace);
    const n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    if (g.index) g = g.toNonIndexed();            // merge needs uniform indexing
    g.deleteAttribute("uv");
    geos.push(g);
  };
  add(new THREE.BoxGeometry(26, 0.4, 18), "6b8a47", 0, -0.2, 0);              // grass / ground
  add(new THREE.BoxGeometry(26, 0.42, 3.2), "5c5862", 0, -0.2, 0.4);          // road
  add(new THREE.BoxGeometry(26, 0.44, 0.18), "efd07a", 0, -0.2, 0.4);         // centre line
  add(new THREE.BoxGeometry(26, 0.46, 1.6), "b4afb0", 0, -0.2, -2.2);         // pavement
  add(new THREE.BoxGeometry(26, 0.46, 1.6), "b4afb0", 0, -0.2, 3.0);
  const palWalls = ["a85a3f", "d08a5c", "b58b5e", "8fb0d8", "e3b389", "7ec0b4", "8a6446"];
  for (let i = 0; i < 9; i++) {                                                 // two rows of buildings (random heights)
    for (const side of [-1, 1]) {
      const w = 2.2 + R() * 1.4, h = 2.0 + R() * 3.2, d = 2.4 + R() * 1.0;
      const x = -11 + i * 2.75 + (R() - 0.5) * 0.3, z = side < 0 ? -5.3 - d / 2 + 1.0 : 6.2 + d / 2 - 0.6;
      add(new THREE.BoxGeometry(w, h, d), palWalls[(R() * palWalls.length) | 0], x, h / 2, z);
      add(new THREE.BoxGeometry(w + 0.2, 0.25, d + 0.2), "5e4332", x, h + 0.1, z);   // roof slab
      for (let wy = 0.9; wy < h - 0.5; wy += 1.1)                                       // windows (cheap detail geometry)
        add(new THREE.BoxGeometry(0.5, 0.5, 0.05), "1f2a47", x - 0.5, wy, z + (side < 0 ? d / 2 + 0.03 : -d / 2 - 0.03));
    }
  }
  for (let i = 0; i < 14; i++) {                                                // trees
    const x = -11 + R() * 22, z = (R() < 0.5 ? -3.0 : 4.0) + (R() - 0.5) * 0.3;
    add(new THREE.CylinderGeometry(0.1, 0.14, 0.9, 6), "5e4332", x, 0.45, z);
    add(new THREE.ConeGeometry(0.62, 1.5, 7), i % 3 ? "46603a" : "6b8a47", x, 1.55, z);
  }
  for (let i = 0; i < 7; i++) {                                                 // lamp posts
    const x = -10 + i * 3.4;
    add(new THREE.CylinderGeometry(0.05, 0.05, 2.1, 5), "3a3640", x, 1.05, -1.6);
    add(new THREE.BoxGeometry(0.28, 0.2, 0.28), "efd07a", x, 2.2, -1.6);
  }
  const g = mergeGeometries(geos, false);
  return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
}

export async function createDiorama(canvas, opts = {}) {
  const o = { w: 1280, h: 720, px: 3, pxPerUnit: 32, npcs: 8, shadows: false, postFullRes: false, outlines: true, dither: false,
    atlasUrl: "atlas.png", atlasJson: "atlas.json", seed: 7, ...opts };
  const gl = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  gl.setPixelRatio(1);
  gl.setSize(o.w, o.h, false);
  gl.autoClear = true;
  gl.info.autoReset = false;                       // count the whole frame (4 passes), not just the last render() call
  const rtW = Math.floor(o.w / o.px), rtH = Math.floor(o.h / o.px);
  const mkRT = (depth) => {
    const rt = new THREE.WebGLRenderTarget(rtW, rtH, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
    if (depth) { rt.depthTexture = new THREE.DepthTexture(rtW, rtH); rt.depthTexture.type = THREE.UnsignedIntType; }
    return rt;
  };
  const rtScene = mkRT(true);                      // 3D colour (linear) + depth
  const rtOut = mkRT(false);                       // palette-quantised result + sprites
  const R = rng(o.seed);

  // ---- scene --------------------------------------------------------------------------------------------------
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8fb0d8);
  scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x6a5a44, 1.1));
  const sun = new THREE.DirectionalLight(0xfff0d0, 2.6);
  sun.position.set(-8, 14, 6);
  if (o.shadows) {
    gl.shadowMap.enabled = true; gl.shadowMap.type = THREE.BasicShadowMap;
    sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 10, bottom: -10, near: 1, far: 40 });
  }
  scene.add(sun);
  const lamps = [new THREE.PointLight(0xffd88a, 0, 7), new THREE.PointLight(0xffd88a, 0, 7)];   // FIXED count (no shader recompiles)
  lamps[0].position.set(-5, 2.2, -1.6); lamps[1].position.set(4, 2.2, -1.6); lamps.forEach((l) => scene.add(l));
  const world = buildStatic(R);
  if (o.shadows) { world.castShadow = true; world.receiveShadow = true; }
  scene.add(world);

  const viewH = rtH / o.pxPerUnit, viewW = viewH * (rtW / rtH);
  const cam = new THREE.OrthographicCamera(-viewW / 2, viewW / 2, viewH / 2, -viewH / 2, 0.1, 80);
  const yaw = Math.PI / 4, pitch = 0.62, dist = 30;
  const camPos = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(dist);
  function snapCamera(target) {
    cam.position.copy(camPos).add(target); cam.lookAt(target); cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const texel = viewH / rtH;                                  // world units per low-res pixel
    const px = Math.round(cam.position.dot(right) / texel) * texel, py = Math.round(cam.position.dot(up) / texel) * texel;
    cam.position.add(right.multiplyScalar(px - cam.position.dot(right))).add(up.multiplyScalar(py - cam.position.dot(up)));
    cam.updateMatrixWorld();
  }

  // ---- sprites (instanced billboards) ------------------------------------------------------------------------------
  const atlasMeta = await (await fetch(o.atlasJson)).json();
  const atlasTex = await new Promise((res, rej) => new THREE.TextureLoader().load(o.atlasUrl, res, undefined, rej));
  atlasTex.magFilter = atlasTex.minFilter = THREE.NearestFilter; atlasTex.generateMipmaps = false; atlasTex.colorSpace = THREE.NoColorSpace;
  const spriteWorld = atlasMeta.cell / o.pxPerUnit;
  const quad = new THREE.PlaneGeometry(1, 1); quad.translate(0, 0.5, 0);
  const frameAttr = new THREE.InstancedBufferAttribute(new Float32Array(o.npcs * 2), 2); frameAttr.setUsage(THREE.DynamicDrawUsage);
  quad.setAttribute("aFrame", frameAttr);
  const spriteMat = new THREE.ShaderMaterial({
    vertexShader: SPRITE_VERT, fragmentShader: SPRITE_FRAG, transparent: false, depthTest: false, depthWrite: false,
    uniforms: { tA: { value: atlasTex }, tD: { value: rtScene.depthTexture }, res: { value: new THREE.Vector2(rtW, rtH) },
      atlasCells: { value: new THREE.Vector2(atlasMeta.cols, atlasMeta.rows) }, spriteWorld: { value: spriteWorld } },
  });
  const sprites = new THREE.InstancedMesh(quad, spriteMat, o.npcs);
  sprites.frustumCulled = false; sprites.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const spriteScene = new THREE.Scene(); spriteScene.add(sprites);
  const npcs = Array.from({ length: o.npcs }, (_, i) => ({
    row: i % atlasMeta.rows, lane: R() < 0.5 ? -2.2 : 3.0 + (R() - 0.5) * 0.6, x: -12 + R() * 24, speed: (0.6 + R() * 0.9) * (R() < 0.5 ? -1 : 1), phase: R() * 4,
  }));
  const m4 = new THREE.Matrix4();
  function updateNpcs(t, dt) {
    for (let i = 0; i < npcs.length; i++) {
      const n = npcs[i]; n.x += n.speed * dt; if (n.x > 12.5) n.x = -12.5; if (n.x < -12.5) n.x = 12.5;
      m4.makeTranslation(n.x, 0, n.lane + Math.sin(n.x * 0.5 + n.phase) * 0.15); sprites.setMatrixAt(i, m4);
      // atlas columns: walk left = 8..11, walk right = 12..15 (right is pre-mirrored in the atlas)
      const step = (((t * 8 + n.phase * 4) | 0) % 4 + 4) % 4;
      frameAttr.setXY(i, (n.speed > 0 ? 12 : 8) + step, n.row);
    }
    sprites.instanceMatrix.needsUpdate = true; frameAttr.needsUpdate = true;
  }

  // ---- fullscreen passes --------------------------------------------------------------------------------------
  const pal = PALETTE_HEX.map(hex2rgb);
  const postMat = new THREE.ShaderMaterial({
    vertexShader: QUAD_VERT, fragmentShader: POST_FRAG, depthTest: false, depthWrite: false,
    uniforms: { tC: { value: rtScene.texture }, tD: { value: rtScene.depthTexture }, res: { value: new THREE.Vector2(rtW, rtH) },
      palLab: { value: pal.map((c) => new THREE.Vector3(...toOklab(c))) }, palS: { value: pal.map((c) => new THREE.Vector3(...c)) },
      outl: { value: o.outlines ? 1 : 0 }, dith: { value: o.dither ? 1 : 0 }, dthr: { value: 0.0009 } },
  });
  const blitMat = new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: BLIT_FRAG, depthTest: false, uniforms: { t: { value: rtOut.texture } } });
  const fsGeo = new THREE.PlaneGeometry(2, 2);
  const postScene = new THREE.Scene(); const postMesh = new THREE.Mesh(fsGeo, postMat); postScene.add(postMesh);
  const blitScene = new THREE.Scene(); blitScene.add(new THREE.Mesh(fsGeo, blitMat));
  const dummyCam = new THREE.Camera();

  let t = 0;
  const api = {
    opts: o, rtW, rtH, renderer: gl, scene,
    render(dt = 1 / 60) {
      gl.info.reset();
      t += dt; updateNpcs(t, dt);
      lamps.forEach((l) => (l.intensity = 8));
      snapCamera(new THREE.Vector3(0, 0, 0.5));
      gl.setRenderTarget(rtScene); gl.render(scene, cam);                       // 1) 3D world -> low-res RT
      if (o.postFullRes) {                                                       // naive: palette pass at canvas resolution
        gl.setRenderTarget(null); gl.render(postScene, dummyCam);
        postMat.uniforms.res.value.set(rtW, rtH);
        return;
      }
      gl.setRenderTarget(rtOut); gl.autoClear = true; gl.render(postScene, dummyCam);   // 2) low-res palette/outline pass
      gl.autoClear = false; gl.render(spriteScene, cam); gl.autoClear = true;           // 3) sprites into the same low-res target
      gl.setRenderTarget(null); gl.render(blitScene, dummyCam);                          // 4) NEAREST upscale to canvas
    },
    info() {
      const i = gl.info;
      return { calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures,
        programs: i.programs ? i.programs.length : 0 };
    },
    dispose() { rtScene.dispose(); rtOut.dispose(); atlasTex.dispose(); gl.dispose(); },
  };
  return api;
}
