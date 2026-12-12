import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

// ---------------------------------------------------------------- constants
// Model space (metres, Y up): X = north, Z = east (entrance faces +Z), origin at the house centre.
const FT = 0.3048;
const toWorld = (x, y, z) => new THREE.Vector3((x - 30) * FT, z * FT, -(y - 15) * FT); // plan feet -> world
const GF = 3.0 * FT, FF = 14.25 * FT, TERRACE = 28.55 * FT;
const EYE = 1.62;
const LAT = 12.85 * Math.PI / 180;

const ROOMS = [
  { name: 'Front yard', p: [29.3, -24, 0], yaw: 0 },
  { name: 'Veranda', p: [29.3, -4, 3], yaw: 0 },
  { name: 'Living room (double height)', p: [29.5, 8.2, 3], yaw: 0.25 },
  { name: 'Dining & island kitchen', p: [26.5, 10.5, 3], yaw: Math.PI / 2 },
  { name: 'Guest bedroom', p: [11.0, 20.4, 3], yaw: 0.6 },
  { name: 'Study / bedroom', p: [50.0, 9.0, 3], yaw: Math.PI * 0.85 },
  { name: 'Spiral stair & lift', p: [29.0, 20.0, 3], yaw: -0.35 },
  { name: 'First floor gallery', p: [24.0, 21.5, 14.25], yaw: Math.PI * 0.85 },
  { name: 'Master bedroom', p: [11.5, 21.0, 14.25], yaw: Math.PI },
  { name: 'Guest room (first floor)', p: [53.0, 23.0, 14.25], yaw: 0.4 },
  { name: "Children's room", p: [53.0, 10.0, 14.25], yaw: Math.PI },
  { name: 'Roof terrace', p: [30.0, 24.0, 28.55], yaw: Math.PI },
];

// ---------------------------------------------------------------- renderer / scene
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;   // keeps the terracotta and laterite colours saturated
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.localClippingEnabled = true;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.05, 1500);
camera.position.set(-17, 5, 21);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 3, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 2.5;
controls.maxDistance = 90;
controls.update();

// Indirect light (hemisphere + sky IBL) is attenuated by the baked AO / sky-visibility map,
// so interiors and eaves darken naturally while the sun supplies direct light and shadows.
const hemi = new THREE.HemisphereLight(0xe3ebf5, 0xa59a86, 0.6);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1dd, 3.0);
sun.castShadow = true;
const SHADOW_RES = Math.min(renderer.capabilities.maxTextureSize, matchMedia('(pointer: coarse)').matches ? 2048 : 4096);
sun.shadow.mapSize.set(SHADOW_RES, SHADOW_RES);
sun.shadow.camera.left = -18; sun.shadow.camera.right = 18;
sun.shadow.camera.top = 18; sun.shadow.camera.bottom = -18;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 140;
sun.shadow.bias = -0.00025;
sun.shadow.normalBias = 0.025;
scene.add(sun, sun.target);

// clipping plane used by the floor cutaways
const clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000);

// ---------------------------------------------------------------- section caps
// Cutaway views clip the house with a horizontal plane. Instead of rendering the inside of the cut
// solids (which z-fights where walls sit on slabs), count front/back faces in the stencil buffer and
// fill every cut solid with a flat 'poche' cap at the plane, like an architectural section drawing.
const stencilBack = new THREE.MeshBasicMaterial({
  side: THREE.BackSide, depthWrite: false, depthTest: false, colorWrite: false,
  stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc,
  stencilFail: THREE.IncrementWrapStencilOp, stencilZFail: THREE.IncrementWrapStencilOp, stencilZPass: THREE.IncrementWrapStencilOp,
  clippingPlanes: [clipPlane],
});
const stencilFront = stencilBack.clone();
stencilFront.side = THREE.FrontSide;
stencilFront.stencilFail = stencilFront.stencilZFail = stencilFront.stencilZPass = THREE.DecrementWrapStencilOp;
stencilFront.clippingPlanes = [clipPlane];
const sectionMeshes = [];
function addSectionStencil(o) {
  for (const m of [stencilBack, stencilFront]) {
    const s = new THREE.Mesh(o.geometry, m);
    s.renderOrder = 1; s.castShadow = s.receiveShadow = false;
    s.raycast = () => {};
    s.visible = false;
    o.add(s); sectionMeshes.push(s);
  }
}
const capMat = new THREE.MeshBasicMaterial({
  color: 0x3d3632, stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
  stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
});
const cap = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), capMat);
cap.rotation.x = -Math.PI / 2;
cap.renderOrder = 2; cap.visible = false; cap.raycast = () => {};
scene.add(cap);
function setSection(on, height) {
  cap.visible = on;
  cap.position.y = height - 0.002;
  for (const s of sectionMeshes) s.visible = on;
}

// ---------------------------------------------------------------- sky
const texLoader = new THREE.TextureLoader();
texLoader.load('./sky.jpg', (tex) => {
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  scene.background = tex;
});
// Image-based lighting comes from a separate small panorama with a neutral ground,
// so ceilings and soffits get a warm bounce instead of the green of the backdrop fields.
texLoader.load('./sky_env.jpg', (tex) => {
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(tex).texture;
  pmrem.dispose(); tex.dispose();
});
scene.environmentIntensity = 0.55;

// ---------------------------------------------------------------- model
const layers = {};               // layer name -> [meshes]
const collidables = [];
const raycaster = new THREE.Raycaster();
raycaster.firstHitOnly = true;
const NO_CLIP = new Set(['trunk', 'frond', 'tree', 'grass', 'soil', 'paving', 'leaf']);
const NO_COLLIDE = new Set(['frond', 'leaf', 'tree']);

const draco = new DRACOLoader().setDecoderPath('./vendor/addons/libs/draco/gltf/');
const loader = new GLTFLoader().setDRACOLoader(draco);
const bar = document.getElementById('bar');
loader.load('./house.glb', (gltf) => {
  const root = gltf.scene;
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const seen = new Set();
  const meshes = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const o of meshes) {
    const nm = (o.name || o.parent?.name || '').split('.')[0];
    const [layer, mat] = nm.includes('__') ? nm.split('__') : ['gf', nm];
    o.userData.layer = layer;
    o.userData.mat = mat;
    (layers[layer] ||= []).push(o);
    o.castShadow = !['grass', 'soil', 'paving'].includes(mat);
    o.receiveShadow = true;
    const m = o.material;
    if (!seen.has(m)) {
      seen.add(m);
      for (const k of ['map', 'normalMap', 'roughnessMap']) if (m[k]) m[k].anisotropy = maxAniso;
      if (mat === 'glass') {
        m.color.set(0x2a3a40); m.metalness = 0; m.roughness = 0.04;
        m.transparent = true; m.opacity = 0.26; m.depthWrite = false; m.envMapIntensity = 1.4;
      }
      if (mat === 'frond' || mat === 'tree') m.side = THREE.DoubleSide;
      if (!NO_CLIP.has(mat)) { m.clippingPlanes = [clipPlane]; m.clipShadows = true; }
      if (mat === 'brass') { m.metalness = 1; m.roughness = 0.3; }
      if (m.aoMap) { m.aoMapIntensity = 0.85; m.aoMap.anisotropy = 1; }
      if (mat === 'floor') m.envMapIntensity = 1.3;   // polished tiles pick up more sky reflection
      if (mat === 'tile') m.envMapIntensity = 0.8;
    }
    if (mat === 'glass') o.castShadow = false;
    o.geometry.computeBoundsTree();
    if (!NO_COLLIDE.has(mat)) collidables.push(o);
    if (!NO_CLIP.has(mat) && mat !== 'glass' && layer !== 'site') addSectionStencil(o);
  }
  scene.add(root);
  root.updateMatrixWorld(true);
  document.getElementById('loading').style.opacity = 0;
  setTimeout(() => document.getElementById('loading').remove(), 650);
  applyMode('exterior', true);
}, (e) => {
  if (e.total) bar.style.width = `${(100 * e.loaded / e.total).toFixed(0)}%`;
}, (err) => {
  document.getElementById('loadtxt').textContent = 'Could not load the model: ' + err.message;
});

// ---------------------------------------------------------------- sun
let hour = 9.5, declination = -23.44;
function updateSun() {
  const dec = declination * Math.PI / 180, h = (hour - 12) * 15 * Math.PI / 180;
  const east = -Math.cos(dec) * Math.sin(h);
  const north = Math.sin(dec) * Math.cos(LAT) - Math.cos(dec) * Math.sin(LAT) * Math.cos(h);
  const up = Math.sin(LAT) * Math.sin(dec) + Math.cos(LAT) * Math.cos(dec) * Math.cos(h);
  const alt = Math.asin(Math.max(-1, Math.min(1, up)));
  sun.position.set(north * 70, up * 70, east * 70);
  sun.target.position.set(0, 0, 0);
  const fade = THREE.MathUtils.clamp(alt / (8 * Math.PI / 180), 0, 1);
  const warm = 1 - THREE.MathUtils.clamp(alt / (35 * Math.PI / 180), 0, 1);
  sun.intensity = 3.0 * fade;
  sun.color.setRGB(1, 0.95 - 0.27 * warm, 0.87 - 0.45 * warm);
  const day = THREE.MathUtils.clamp((alt + 0.1) / 0.5, 0, 1);
  hemi.intensity = 0.15 + 0.5 * day;
  scene.environmentIntensity = 0.25 + 0.5 * day;
  const hh = Math.floor(hour), mm = Math.round((hour - hh) * 60) % 60;
  const h12 = ((hh + 11) % 12) + 1;
  document.getElementById('hourLabel').textContent = `${h12}:${String(mm).padStart(2, '0')} ${hh >= 12 ? 'PM' : 'AM'}`;
}
document.getElementById('hour').addEventListener('input', (e) => { hour = +e.target.value; updateSun(); });
document.querySelectorAll('#seasons .chip').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#seasons .chip').forEach((c) => c.classList.toggle('on', c === b));
  declination = +b.dataset.dec; updateSun();
}));
updateSun();

// ---------------------------------------------------------------- modes
let mode = 'exterior';
const VIEWS = {
  exterior: { pos: [-17, 5, 21], target: [0, 3, 0], hide: [], clip: 1000 },
  gf: { pos: [7, 21, 17], target: [0, 0.6, -0.5], hide: ['ff', 'ffslab', 'gfroof', 'roof'], clip: GF + 1.95 },
  ff: { pos: [7, 25, 17], target: [0, 4.0, -0.5], hide: ['roof'], clip: FF + 1.95 },
};
let tween = null;
// pull the camera back on tall (portrait) screens so the whole house fits
function fitPos(v) {
  const t = new THREE.Vector3(...v.target), p = new THREE.Vector3(...v.pos);
  const k = camera.aspect < 1 ? Math.min(2.3, 1.2 / camera.aspect) : 1;
  return t.add(p.sub(t).multiplyScalar(k));
}
function flyTo(pos, target, dur = 1.1) {
  tween = { t: 0, dur, p0: camera.position.clone(), p1: new THREE.Vector3(...pos), t0: controls.target.clone(), t1: new THREE.Vector3(...target) };
}

function setLayerVisibility(hidden) {
  for (const [name, list] of Object.entries(layers)) for (const m of list) m.visible = !hidden.includes(name);
}

function applyMode(m, instant = false) {
  const prev = mode;
  mode = m;
  document.querySelectorAll('#modes .seg').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  const walk = m === 'walk';
  document.getElementById('walkctl').hidden = !walk;
  document.getElementById('crosshair').classList.toggle('hidden', !walk || !pointerLocked);
  document.getElementById('joy').classList.toggle('hidden', !walk || !isTouch);
  document.getElementById('walkhelp').classList.toggle('hidden', !walk || isTouch || pointerLocked);
  document.getElementById('floorbadge').classList.toggle('hidden', !walk);
  document.getElementById('hint').textContent = walk
    ? (isTouch ? 'Left stick to move · drag anywhere else to look · walk up the spiral stair, or pick a room' : 'Click the view to walk · W A S D to move · Shift to run · walk up the spiral stair, or pick a room')
    : m === 'exterior' ? 'Drag to orbit · scroll or pinch to zoom · right-drag or two fingers to pan'
    : 'Floor cut away above head height · drag to orbit · zoom in to look into rooms';
  if (walk) {
    controls.enabled = false;
    setLayerVisibility([]);
    clipPlane.constant = 1000;
    setSection(false, 0);
    camera.near = 0.05;
    camera.fov = camera.aspect < 1 ? 82 : 70; camera.updateProjectionMatrix();
    if (prev !== 'walk') teleport(ROOMS[0]);
    return;
  }
  if (document.pointerLockElement) document.exitPointerLock();
  controls.enabled = true;
  camera.near = 0.3;   // orbit views never get closer than 2.5 m; a larger near plane keeps depth precision
  camera.fov = 50; camera.updateProjectionMatrix();
  const v = VIEWS[m];
  setLayerVisibility(v.hide);
  clipPlane.constant = v.clip;
  setSection(m !== 'exterior', v.clip);
  const pos = fitPos(v);
  if (prev === 'walk' || instant) {
    camera.position.copy(pos); controls.target.set(...v.target); controls.update();
  } else flyTo(pos.toArray(), v.target);
}
document.querySelectorAll('#modes .seg').forEach((b) => b.addEventListener('click', () => applyMode(b.dataset.mode)));
document.getElementById('reset').addEventListener('click', () => {
  if (mode === 'walk') teleport(ROOMS[+document.getElementById('goto').value || 0]);
  else flyTo(fitPos(VIEWS[mode]).toArray(), VIEWS[mode].target);
});

// ---------------------------------------------------------------- walk mode
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
const gotoSel = document.getElementById('goto');
ROOMS.forEach((r, i) => gotoSel.add(new Option(r.name, i)));
gotoSel.addEventListener('change', () => { teleport(ROOMS[+gotoSel.value]); gotoSel.blur(); canvas.focus(); });

const player = { feet: new THREE.Vector3(), yaw: 0, pitch: 0, vy: 0 };
function teleport(r) {
  const p = toWorld(...r.p);
  player.feet.copy(p); player.yaw = r.yaw; player.pitch = -0.04; player.vy = 0;
  snapToFloor(true);
  gotoSel.value = ROOMS.indexOf(r);
}

const keys = new Set();
addEventListener('keydown', (e) => {
  if (mode !== 'walk' || e.target.tagName === 'SELECT') return;
  keys.add(e.code);
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

let pointerLocked = false;
canvas.addEventListener('click', () => { if (mode === 'walk' && !isTouch && !pointerLocked) canvas.requestPointerLock?.(); });
document.getElementById('walkhelp').addEventListener('click', () => canvas.requestPointerLock?.());
document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === canvas;
  if (mode === 'walk') applyModeUI();
});
function applyModeUI() {
  document.getElementById('crosshair').classList.toggle('hidden', !pointerLocked);
  document.getElementById('walkhelp').classList.toggle('hidden', isTouch || pointerLocked);
}
document.addEventListener('mousemove', (e) => {
  if (mode !== 'walk' || !pointerLocked) return;
  player.yaw -= e.movementX * 0.0023;
  player.pitch = THREE.MathUtils.clamp(player.pitch - e.movementY * 0.0023, -1.45, 1.45);
});

// touch: joystick for moving, drag elsewhere to look
const joy = document.getElementById('joy'), knob = joy.querySelector('i');
const stick = { id: null, x: 0, y: 0 };
let lookTouch = null;
joy.addEventListener('pointerdown', (e) => { stick.id = e.pointerId; joy.setPointerCapture(e.pointerId); moveStick(e); });
joy.addEventListener('pointermove', (e) => { if (e.pointerId === stick.id) moveStick(e); });
const endStick = (e) => { if (e.pointerId === stick.id) { stick.id = null; stick.x = stick.y = 0; knob.style.transform = ''; } };
joy.addEventListener('pointerup', endStick); joy.addEventListener('pointercancel', endStick);
function moveStick(e) {
  const r = joy.getBoundingClientRect();
  let dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2), dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
  const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
  stick.x = dx; stick.y = dy;
  knob.style.transform = `translate(${dx * 36}px, ${dy * 36}px)`;
}
canvas.addEventListener('pointerdown', (e) => {
  if (mode !== 'walk' || e.pointerType === 'mouse') return;
  lookTouch = { id: e.pointerId, x: e.clientX, y: e.clientY };
});
canvas.addEventListener('pointermove', (e) => {
  if (!lookTouch || e.pointerId !== lookTouch.id) return;
  player.yaw += (e.clientX - lookTouch.x) * 0.005;
  player.pitch = THREE.MathUtils.clamp(player.pitch + (e.clientY - lookTouch.y) * 0.005, -1.4, 1.4);
  lookTouch.x = e.clientX; lookTouch.y = e.clientY;
});
const endLook = (e) => { if (lookTouch && e.pointerId === lookTouch.id) lookTouch = null; };
canvas.addEventListener('pointerup', endLook); canvas.addEventListener('pointercancel', endLook);

const DOWN = new THREE.Vector3(0, -1, 0);
const STEP = 0.3, RADIUS = 0.28;
function rayHit(origin, dir, far) {
  raycaster.set(origin, dir); raycaster.far = far;
  const hits = raycaster.intersectObjects(collidables, false);
  for (const h of hits) if (h.object.visible) return h;
  return null;
}
function snapToFloor(force = false) {
  const o = player.feet.clone(); o.y += force ? 1.0 : STEP;
  const h = rayHit(o, DOWN, force ? 3 : 60);
  if (h) {
    if (force || h.point.y >= player.feet.y - 0.02) { player.feet.y = h.point.y; player.vy = 0; return true; }
  }
  return false;
}
const tmpDir = new THREE.Vector3();
function blocked(from, dir, dist) {
  for (const hgt of [STEP + 0.08, 1.0, 1.55]) {
    const o = from.clone(); o.y += hgt;
    if (rayHit(o, dir, dist + RADIUS)) return true;
  }
  return false;
}
function walkStep(dt) {
  let f = 0, s = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) f += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) f -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) s += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) s -= 1;
  f -= stick.y; s += stick.x;
  const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 3.4 : 1.6) * Math.min(1, Math.hypot(f, s) || 0);
  if (speed > 0) {
    const l = Math.hypot(f, s); f /= l; s /= l;
    const fwd = new THREE.Vector3(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
    const right = new THREE.Vector3(Math.cos(player.yaw), 0, -Math.sin(player.yaw));
    const move = fwd.multiplyScalar(f).add(right.multiplyScalar(s)).multiplyScalar(speed * dt);
    const dist = move.length();
    tmpDir.copy(move).normalize();
    if (!blocked(player.feet, tmpDir, dist)) player.feet.add(move);
    else {
      // slide along walls
      for (const axis of [new THREE.Vector3(move.x, 0, 0), new THREE.Vector3(0, 0, move.z)]) {
        const d = axis.length(); if (d < 1e-5) continue;
        if (!blocked(player.feet, axis.clone().normalize(), d)) { player.feet.add(axis); break; }
      }
    }
  }
  // gravity / stairs
  if (!snapToFloor()) {
    player.vy -= 9.8 * dt;
    const fall = -player.vy * dt;
    const o = player.feet.clone(); o.y += 0.05;
    const h = rayHit(o, DOWN, fall + 0.05);
    if (h) { player.feet.y = h.point.y; player.vy = 0; } else player.feet.y -= fall;
    if (player.feet.y < -5) teleport(ROOMS[0]);
  }
  camera.position.set(player.feet.x, player.feet.y + EYE, player.feet.z);
  targetExposure = isIndoors(player.feet) ? 1.55 : 1.0;
  camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
  const y = player.feet.y;
  const lvl = y > TERRACE - 0.4 ? 'Roof terrace' : y > FF - 0.4 ? 'First floor' : y > GF - 0.3 ? 'Ground floor' : 'Outside';
  const badge = document.getElementById('floorbadge');
  if (badge.textContent !== lvl) badge.textContent = lvl;
}

// simple eye adaptation: open up the exposure indoors, like a camera would
let targetExposure = 1.0;
const X0 = (15.5 - 30) * FT, X1 = (43.1 - 30) * FT, ZBACK = -(36 - 15) * FT, ZFRONT = -(0 - 15) * FT, ZVER = -(6 - 15) * FT;
function isIndoors(p) {
  if (p.y < GF - 0.25 || p.y > TERRACE - 0.4) return false;
  if (p.z < ZBACK || p.z > ZFRONT || Math.abs(p.x) > 30 * FT) return false;
  return p.z < ZVER || p.x < X0 || p.x > X1;   // the veranda strip in front of the living room is outdoors
}

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

renderer.setAnimationLoop(() => {
  const frame = Math.min(clock.getDelta(), 0.25);
  const dt = Math.min(frame, 0.05);
  if (mode === 'walk') {
    // sub-step so collisions stay reliable on slow devices
    let rem = frame;
    while (rem > 1e-4) { const h = Math.min(rem, 0.05); walkStep(h); rem -= h; }
  } else {
    if (tween) {
      tween.t += dt / tween.dur;
      const k = tween.t >= 1 ? 1 : 1 - Math.pow(1 - tween.t, 3);
      camera.position.lerpVectors(tween.p0, tween.p1, k);
      controls.target.lerpVectors(tween.t0, tween.t1, k);
      if (tween.t >= 1) tween = null;
    }
    controls.update();
  }
  if (mode !== 'walk') targetExposure = 1.0;
  renderer.toneMappingExposure += (targetExposure - renderer.toneMappingExposure) * Math.min(1, frame * 2.5);
  renderer.render(scene, camera);
});
