// Procedural low-poly models for the Building view. Everything is built from primitives and
// canvas textures: no external assets.
import * as THREE from 'three';

// Shared resources are cached for the lifetime of the scene(s) that use them. They must never
// be disposed while a rebuild is in progress: only `disposeModels()` (once the last user is
// gone) may release them.
const mats = new Map<string, THREE.MeshStandardMaterial>();
let sharedMats = new WeakSet<THREE.Material>();
let sharedGeos = new WeakSet<THREE.BufferGeometry>();
let modelUsers = 0;

/** Number of scenes currently relying on the shared cache (exported for tests/telemetry). */
export const modelUserCount = (): number => modelUsers;

/** Shared standard material per colour/finish (cached; disposed with disposeModels()). */
export function mat(
  color: string | number,
  o: { rough?: number; metal?: number; emissive?: string | number; opacity?: number } = {},
) {
  const key = `${color}|${o.rough ?? 0.8}|${o.metal ?? 0}|${o.emissive ?? ''}|${o.opacity ?? 1}`;
  let m = mats.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color,
      roughness: o.rough ?? 0.8,
      metalness: o.metal ?? 0,
      ...(o.emissive !== undefined ? { emissive: new THREE.Color(o.emissive), emissiveIntensity: 0.9 } : {}),
      ...(o.opacity !== undefined && o.opacity < 1 ? { transparent: true, opacity: o.opacity, depthWrite: false } : {}),
    });
    mats.set(key, m);
    sharedMats.add(m);
  }
  return m;
}

/** True for the cached materials returned by `mat()`. Such materials are shared by many meshes. */
export function isSharedMaterial(m: THREE.Material | undefined): boolean {
  return !!m && sharedMats.has(m);
}

/** True for the cached geometries returned by `box()`. Such geometries are shared by many meshes. */
export function isSharedGeometry(g: THREE.BufferGeometry | undefined): boolean {
  return !!g && sharedGeos.has(g);
}

/** Register a scene (or another user) that relies on the shared model cache. */
export function acquireModels(): void {
  modelUsers += 1;
}

/** Drop a reference to the shared model cache; the last user disposes it. */
export function releaseModels(): void {
  modelUsers = Math.max(0, modelUsers - 1);
  if (modelUsers === 0) disposeModels();
}

export function disposeModels(): void {
  for (const m of mats.values()) m.dispose();
  mats.clear();
  sharedMats = new WeakSet();
  for (const g of geos.values()) g.dispose();
  geos.clear();
  sharedGeos = new WeakSet();
}

const geos = new Map<string, THREE.BufferGeometry>();
function boxGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const k = `${w.toFixed(3)}x${h.toFixed(3)}x${d.toFixed(3)}`;
  let g = geos.get(k);
  if (!g) {
    g = new THREE.BoxGeometry(w, h, d);
    geos.set(k, g);
    sharedGeos.add(g);
  }
  return g;
}

/**
 * Dispose the resources owned by a detached/replaced subtree. Shared cached materials and
 * geometries are left alone (they are still used by other floors/objects), and textures are
 * released together with the material that references them. Each resource is disposed once,
 * even if several meshes share it.
 */
export function disposeTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    // Sprites reuse a single module-level quad geometry; it must never be disposed.
    if (mesh.geometry && !(o as { isSprite?: boolean }).isSprite && !isSharedGeometry(mesh.geometry))
      geometries.add(mesh.geometry);
    const mm = mesh.material;
    for (const m of Array.isArray(mm) ? mm : mm ? [mm] : []) if (!isSharedMaterial(m)) materials.add(m);
  });
  for (const m of materials) {
    const std = m as THREE.MeshStandardMaterial;
    for (const t of [std.map, std.emissiveMap, std.normalMap, std.roughnessMap, std.metalnessMap, std.alphaMap])
      if (t) textures.add(t);
    m.dispose();
  }
  for (const t of textures) t.dispose();
  for (const g of geometries) g.dispose();
}

/** A box resting on y=0 at (x, z) (centre), casting and receiving shadows. */
export function box(
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  shadows = true,
): THREE.Mesh {
  const m = new THREE.Mesh(boxGeo(w, h, d), material);
  m.position.set(x, y + h / 2, z);
  m.castShadow = shadows;
  m.receiveShadow = true;
  return m;
}

export const PALETTE = {
  floorWood: '#c9a27a',
  floorTile: '#e9ebee',
  carpet: '#5d6f86',
  wall: '#f4f2ee',
  wallTrim: '#8d97a8',
  glass: '#bfe3f2',
  desk: '#b7865a',
  deskDark: '#3b3f47',
  metal: '#9aa3ad',
  black: '#23262b',
  plantPot: '#e8e2d6',
  leaf: '#3f8f4f',
  leafDark: '#2f6e3d',
  sofa: '#b8a48c',
  sky: '#cfe3f3',
};

// ------------------------------------------------------------------ canvas textures

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const c = cv.getContext('2d')!;
  draw(c);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Window grid for tower facades. `lit` is the share of warm-lit windows. */
export function facadeTexture(seed: number, base: string, lit = 0.25): THREE.CanvasTexture {
  let s = seed || 1;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const t = canvasTex(128, 256, (c) => {
    c.fillStyle = base;
    c.fillRect(0, 0, 128, 256);
    for (let y = 4; y < 256; y += 16) {
      for (let x = 4; x < 128; x += 12) {
        const r = rnd();
        c.fillStyle = r < lit ? '#ffe7a8' : r < lit + 0.5 ? '#9fb8cc' : '#6f8599';
        c.fillRect(x, y, 8, 10);
      }
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Monitor screen with code-like lines; scroll it by moving texture.offset.y. */
export function screenTexture(tint: string): THREE.CanvasTexture {
  const t = canvasTex(64, 128, (c) => {
    c.fillStyle = '#0d1117';
    c.fillRect(0, 0, 64, 128);
    const cols = [tint, '#7ee0a3', '#9cc8ff', '#e6a7ff', '#d0d4da'];
    for (let y = 4, i = 0; y < 128; y += 6, i++) {
      const indent = ((i * 7) % 4) * 5;
      const len = 10 + ((i * 13) % 34);
      c.fillStyle = cols[i % cols.length]!;
      c.fillRect(4 + indent, y, len, 2);
    }
  });
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, 0.5);
  return t;
}

/** Rounded label sprite (name plate or speech bubble). World size scales with text length. */
export function labelSprite(
  lines: { text: string; color?: string; bold?: boolean }[],
  o: { bg?: string; dot?: string; maxChars?: number; tail?: boolean; scale?: number } = {},
): THREE.Sprite {
  const maxChars = o.maxChars ?? 28;
  const clipped = lines.map((l) => ({
    ...l,
    text: l.text.length > maxChars ? l.text.slice(0, maxChars - 1) + '…' : l.text,
  }));
  const font = (b?: boolean) => `${b ? 600 : 500} 30px "Segoe UI", Inter, system-ui, sans-serif`;
  const meas = document.createElement('canvas').getContext('2d')!;
  let w = 0;
  for (const l of clipped) {
    meas.font = font(l.bold);
    w = Math.max(w, meas.measureText(l.text).width);
  }
  const padX = 26;
  const dotW = o.dot ? 30 : 0;
  const cw = Math.ceil(w + padX * 2 + dotW);
  const lh = 40;
  const tail = o.tail ? 18 : 0;
  const ch = clipped.length * lh + 24 + tail;
  const tex = canvasTex(cw, ch, (c) => {
    const r = 18;
    const hh = ch - tail;
    c.fillStyle = o.bg ?? 'rgba(20,22,27,0.92)';
    c.beginPath();
    c.moveTo(r, 0);
    c.arcTo(cw, 0, cw, hh, r);
    c.arcTo(cw, hh, 0, hh, r);
    if (tail) {
      c.lineTo(cw / 2 + 14, hh);
      c.lineTo(cw / 2, ch);
      c.lineTo(cw / 2 - 14, hh);
    }
    c.arcTo(0, hh, 0, 0, r);
    c.arcTo(0, 0, cw, 0, r);
    c.closePath();
    c.fill();
    if (o.dot) {
      c.fillStyle = o.dot;
      c.beginPath();
      c.arc(padX + 8, 12 + lh / 2, 8, 0, Math.PI * 2);
      c.fill();
    }
    clipped.forEach((l, i) => {
      c.font = font(l.bold);
      c.fillStyle = l.color ?? '#ffffff';
      c.textBaseline = 'middle';
      c.fillText(l.text, padX + dotW, 12 + lh * i + lh / 2);
    });
  });
  const sm = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
  const sp = new THREE.Sprite(sm);
  const k = (o.scale ?? 1) / 90;
  sp.scale.set(cw * k, ch * k, 1);
  sp.center.set(0.5, 0);
  sp.renderOrder = 10;
  return sp;
}

export function disposeSprite(sp: THREE.Sprite): void {
  sp.material.map?.dispose();
  sp.material.dispose();
}

// ------------------------------------------------------------------ furniture

export function desk(): { group: THREE.Group; screen: THREE.Mesh; screenMat: THREE.MeshStandardMaterial } {
  const g = new THREE.Group();
  const top = box(1.8, 0.06, 0.8, mat(PALETTE.desk, { rough: 0.6 }), 0, 0.72, 0);
  g.add(top);
  for (const [x, z] of [
    [-0.84, -0.34],
    [0.84, -0.34],
    [-0.84, 0.34],
    [0.84, 0.34],
  ] as const)
    g.add(box(0.05, 0.72, 0.05, mat(PALETTE.deskDark), x, 0, z));
  g.add(box(1.6, 0.4, 0.04, mat(PALETTE.deskDark), 0, 0.3, -0.36)); // modesty panel
  // monitor (faces -z toward the seat, which is behind the desk)
  g.add(box(0.06, 0.32, 0.06, mat(PALETTE.black), 0, 0.78, 0.12));
  g.add(box(0.3, 0.02, 0.2, mat(PALETTE.black), 0, 0.78, 0.12));
  const frame = box(0.92, 0.56, 0.05, mat(PALETTE.black, { rough: 0.4 }), 0, 1.0, 0.14);
  g.add(frame);
  const screenMat = new THREE.MeshStandardMaterial({
    color: '#000000',
    emissive: '#ffffff',
    emissiveIntensity: 1,
    roughness: 0.3,
  });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.84, 0.48), screenMat);
  screen.position.set(0, 1.28, 0.112);
  screen.rotation.y = Math.PI;
  g.add(screen);
  // keyboard, mug, papers
  g.add(box(0.5, 0.02, 0.16, mat('#d9dce1'), 0, 0.78, -0.12));
  g.add(box(0.08, 0.1, 0.08, mat('#e45b4f'), 0.62, 0.78, -0.05));
  g.add(box(0.26, 0.01, 0.34, mat('#ffffff'), -0.6, 0.78, 0.02));
  return { group: g, screen, screenMat };
}

export function chair(color = '#2c3440'): THREE.Group {
  const g = new THREE.Group();
  g.add(box(0.5, 0.08, 0.5, mat(color), 0, 0.45, 0));
  g.add(box(0.5, 0.55, 0.07, mat(color), 0, 0.53, -0.24));
  g.add(box(0.06, 0.45, 0.06, mat(PALETTE.metal, { metal: 0.6, rough: 0.4 }), 0, 0, 0));
  g.add(box(0.56, 0.04, 0.08, mat(PALETTE.black), 0, 0.02, 0));
  g.add(box(0.08, 0.04, 0.56, mat(PALETTE.black), 0, 0.02, 0));
  return g;
}

export function plant(seed: number, big = false): THREE.Group {
  const g = new THREE.Group();
  const s = big ? 1.4 : 1;
  g.add(box(0.36 * s, 0.4 * s, 0.36 * s, mat(PALETTE.plantPot), 0, 0, 0));
  const leafM = [mat(PALETTE.leaf), mat(PALETTE.leafDark)];
  const n = 5 + (seed % 3);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (seed % 10) * 0.1;
    const leaf = new THREE.Mesh(new THREE.ConeGeometry(0.11 * s, 0.75 * s, 5), leafM[i % 2]);
    leaf.position.set(Math.cos(a) * 0.1 * s, 0.75 * s, Math.sin(a) * 0.1 * s);
    leaf.rotation.set(Math.sin(a) * 0.5, 0, -Math.cos(a) * 0.5);
    leaf.castShadow = true;
    g.add(leaf);
  }
  return g;
}

export function bookshelf(seed: number): THREE.Group {
  const g = new THREE.Group();
  g.add(box(1.0, 1.7, 0.34, mat('#8b6a4c'), 0, 0, 0));
  const cols = ['#c0504d', '#4f81bd', '#9bbb59', '#f2c14e', '#8064a2', '#4bacc6'];
  for (let shelf = 0; shelf < 4; shelf++) {
    let x = -0.42;
    let i = seed + shelf * 3;
    while (x < 0.4) {
      const w = 0.05 + ((i * 7) % 5) * 0.012;
      const h = 0.22 + ((i * 3) % 4) * 0.03;
      g.add(box(w, h, 0.24, mat(cols[i % cols.length]!), x + w / 2, 0.12 + shelf * 0.4, 0.04, false));
      x += w + 0.01;
      i++;
    }
  }
  return g;
}

export function sofa(color = PALETTE.sofa): THREE.Group {
  const g = new THREE.Group();
  g.add(box(2.0, 0.4, 0.85, mat(color), 0, 0, 0));
  g.add(box(2.0, 0.5, 0.22, mat(color), 0, 0.4, -0.32));
  g.add(box(0.2, 0.3, 0.85, mat(color), -0.9, 0.4, 0));
  g.add(box(0.2, 0.3, 0.85, mat(color), 0.9, 0.4, 0));
  return g;
}

export function waterCooler(): THREE.Group {
  const g = new THREE.Group();
  g.add(box(0.4, 1.0, 0.4, mat('#f1f3f5'), 0, 0, 0));
  const bottle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.16, 0.45, 12),
    mat('#8fd0f0', { opacity: 0.7, rough: 0.1 }),
  );
  bottle.position.y = 1.23;
  g.add(bottle);
  return g;
}

export function coffeeTable(): THREE.Group {
  const g = new THREE.Group();
  g.add(box(1.1, 0.05, 0.6, mat('#3d3f45', { rough: 0.3 }), 0, 0.38, 0));
  g.add(box(0.9, 0.38, 0.06, mat(PALETTE.metal, { metal: 0.5 }), 0, 0, 0));
  return g;
}

// ------------------------------------------------------------------ people

export interface Person {
  group: THREE.Group;
  body: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  head: THREE.Mesh;
}

const SKIN = ['#f2d0b4', '#e0b48f', '#c68c63', '#8d5a3b', '#f5dcc5'];
const HAIR = ['#2b1d14', '#5a3b22', '#a8743c', '#1d1d1f', '#d9b36a', '#7b2f22'];
const PANTS = ['#2d3a4f', '#3a3a3f', '#4a3c2f', '#1f2a36'];

function limb(len: number, w: number, m: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const mesh = new THREE.Mesh(boxGeo(w, len, w), m);
  mesh.position.y = -len / 2;
  mesh.castShadow = true;
  g.add(mesh);
  return g;
}

/** A small low-poly person. Pivots: legs at the hips, arms at the shoulders. */
export function person(seed: number, shirt: string): Person {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const skin = mat(SKIN[seed % SKIN.length]!);
  const shirtM = mat(shirt, { rough: 0.7 });
  const pantsM = mat(PANTS[(seed >> 3) % PANTS.length]!);
  const legL = limb(0.78, 0.15, pantsM);
  const legR = limb(0.78, 0.15, pantsM);
  legL.position.set(-0.1, 0.8, 0);
  legR.position.set(0.1, 0.8, 0);
  body.add(legL, legR);
  const torso = box(0.42, 0.6, 0.24, shirtM, 0, 0.78, 0);
  body.add(torso);
  const armL = limb(0.56, 0.12, shirtM);
  const armR = limb(0.56, 0.12, shirtM);
  armL.position.set(-0.28, 1.34, 0);
  armR.position.set(0.28, 1.34, 0);
  // hands
  for (const a of [armL, armR]) {
    const hand = new THREE.Mesh(boxGeo(0.11, 0.1, 0.11), skin);
    hand.position.y = -0.6;
    a.add(hand);
  }
  body.add(armL, armR);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 12), skin);
  head.position.y = 1.58;
  head.castShadow = true;
  body.add(head);
  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 14, 8, 0, Math.PI * 2, 0, Math.PI * (0.45 + ((seed >> 5) % 3) * 0.07)),
    mat(HAIR[(seed >> 1) % HAIR.length]!),
  );
  hair.position.y = 1.6;
  hair.rotation.x = -0.25;
  body.add(hair);
  return { group, body, legL, legR, armL, armR, head };
}

// ------------------------------------------------------------------ city

export function tree(seed: number): THREE.Group {
  const g = new THREE.Group();
  const trunk = box(0.22, 1.2, 0.22, mat('#7a5232'), 0, 0, 0);
  g.add(trunk);
  const crownM = mat(seed % 2 ? '#4f9a48' : '#5aa653');
  for (let i = 0; i < 3; i++) {
    const s = new THREE.Mesh(new THREE.IcosahedronGeometry(0.9 - i * 0.15, 0), crownM);
    s.position.set(((seed >> i) % 3) * 0.15 - 0.15, 1.7 + i * 0.55, ((seed >> (i + 2)) % 3) * 0.15 - 0.15);
    s.castShadow = true;
    g.add(s);
  }
  return g;
}

export function streetLight(): THREE.Group {
  const g = new THREE.Group();
  g.add(box(0.12, 4.2, 0.12, mat('#5d646d', { metal: 0.4 }), 0, 0, 0));
  g.add(box(0.9, 0.1, 0.14, mat('#5d646d', { metal: 0.4 }), 0.4, 4.1, 0));
  g.add(box(0.3, 0.08, 0.2, mat('#fff6d6', { emissive: '#fff1c2' }), 0.8, 4.0, 0, false));
  return g;
}

export function car(color: string): THREE.Group {
  const g = new THREE.Group();
  g.add(box(1.9, 0.5, 0.95, mat(color, { rough: 0.35, metal: 0.2 }), 0, 0.22, 0));
  g.add(box(1.0, 0.38, 0.86, mat('#29313b', { rough: 0.2 }), -0.1, 0.72, 0));
  for (const x of [-0.62, 0.62])
    for (const z of [-0.48, 0.48]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.14, 10), mat('#16181b'));
      w.rotation.x = Math.PI / 2;
      w.position.set(x, 0.2, z);
      g.add(w);
    }
  if (color === '#f2c230') g.add(box(0.36, 0.12, 0.2, mat('#fffbe8', { emissive: '#fff2b0' }), -0.1, 0.91, 0, false)); // taxi sign
  return g;
}
