// The Building view's 3D scene: a Manhattan office tower where each workspace is a floor and
// each agent session has its own office. Agents sit and work at their desks; when one messages
// another through Agent Teams it walks over, says it, and walks back.
//
// Rendering is disposable, conversation state is not: a floor's geometry is torn down and
// rebuilt whenever the tower is rebuilt (focus change, floors appearing/disappearing, a resize
// changing the column count), but queued/in-flight conversations live in `Conversations`. When
// the floor comes back, the walk resumes on a route recomputed from the new office slots.
// Name plates, status markers and speech bubbles belong to the rebuilt views, so a rebuild can
// never duplicate them or leave them hanging off a removed object.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SessionStatus } from '@shared/types';
import {
  along,
  colsFor,
  colsForView,
  floorPlan,
  FLOOR_H,
  hash,
  pathLength,
  type FloorPlan,
  type OfficeSlot,
  type Pt,
} from './layout';
import { Conversations } from './conversation';
import {
  acquireModels,
  bookshelf,
  box,
  car,
  chair,
  coffeeTable,
  desk,
  disposeSprite,
  disposeTree,
  facadeTexture,
  labelSprite,
  mat,
  PALETTE,
  person,
  plant,
  releaseModels,
  screenTexture,
  sofa,
  streetLight,
  tree,
  waterCooler,
  type Person,
} from './models';

export interface AgentInfo {
  id: string;
  name: string;
  task: string;
  status: SessionStatus;
  color: string;
  lead?: boolean;
  paused?: boolean;
}

export interface FloorInfo {
  id: string;
  name: string;
  agents: AgentInfo[];
}

interface Callbacks {
  onPickAgent: (sessionId: string) => void;
  onPickFloor: (index: number) => void;
}

const LOBBY_H = 4.6;
const EXTRA_FLOORS = 7; // other tenants above, so it reads as a tower
const STATUS_DOT: Record<SessionStatus, string> = {
  starting: '#9cc8ff',
  working: '#3ecf8e',
  waiting: '#f5a524',
  idle: '#8b93a1',
  error: '#ef4444',
  exited: '#5b616b',
};
const STATUS_WORD: Record<SessionStatus, string> = {
  starting: 'starting',
  working: 'working',
  waiting: 'needs you',
  idle: 'idle',
  error: 'error',
  exited: 'away',
};

/** Rendered state for one agent on the floor currently shown. */
interface AgentView {
  info: AgentInfo;
  slot: OfficeSlot;
  person: Person;
  screenMat: THREE.MeshStandardMaterial;
  screenTex: THREE.CanvasTexture;
  floorMat: THREE.MeshStandardMaterial;
  plate: THREE.Sprite | null;
  plateKey: string;
  marker: THREE.Sprite | null;
  /** Bubble owned by this view (never shared, never duplicated across rebuilds). */
  bubble: THREE.Sprite | null;
  phase: number;
  lookAt: number | null;
  /** Notices waiting for this agent while its floor is not rendered. */
  pending: { text: string; title: string }[];
}

const floorY = (k: number) => LOBBY_H + k * FLOOR_H;

export class BuildingScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.OrthographicCamera;
  private controls: OrbitControls;
  private sun: THREE.DirectionalLight;
  private clock = new THREE.Clock();
  private raf = 0;
  private ro: ResizeObserver;
  private city = new THREE.Group();
  private tower = new THREE.Group();
  private interior = new THREE.Group();
  private exteriors: THREE.Group[] = [];
  private crown = new THREE.Group();
  private cars: { mesh: THREE.Group; t: number; speed: number }[] = [];
  private loop: Pt[] = [];
  private loopLen = 0;
  private floors: FloorInfo[] = [];
  private structureKey = '';
  private plan: FloorPlan = floorPlan(2);
  private focused: number | null = null;
  /** Rendered agents on the focused floor. Render-only; rebuilt from `talks` every time. */
  private agents = new Map<string, AgentView>();
  /** Conversation state (survives floor/tower rebuilds) and message-id dedup. */
  private talks = new Conversations();
  /** Notices for agents whose floor is not rendered, flushed when that floor is built. */
  private pendingNotices = new Map<string, { text: string; title: string }[]>();
  private notices: { sprite: THREE.Sprite; until: number; owner: string }[] = [];
  private pickables: THREE.Object3D[] = [];
  private hovered: THREE.MeshStandardMaterial | null = null;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private tween: { from: THREE.Vector3; to: THREE.Vector3; z0: number; z1: number; t: number } | null = null;
  private disposed = false;

  constructor(
    private el: HTMLElement,
    private cb: Callbacks,
    private projectName: string,
  ) {
    acquireModels();
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    el.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = 'block';

    this.scene.background = new THREE.Color(PALETTE.sky);
    const w = el.clientWidth || 800;
    const h = el.clientHeight || 600;
    this.camera = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, -500, 1000);
    this.camera.position.set(60, 62, 60);
    this.camera.zoom = 14;
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minPolarAngle = 0.55;
    this.controls.maxPolarAngle = 1.2;
    this.controls.minZoom = 4;
    this.controls.maxZoom = 60;
    this.controls.screenSpacePanning = true;

    this.scene.add(new THREE.HemisphereLight('#eaf4ff', '#9aa49a', 1.4));
    this.sun = new THREE.DirectionalLight('#fff3df', 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.02;
    const sc = this.sun.shadow.camera;
    sc.left = -45;
    sc.right = 45;
    sc.top = 45;
    sc.bottom = -45;
    sc.near = 1;
    sc.far = 260;
    this.scene.add(this.sun, this.sun.target);

    this.scene.add(this.city, this.tower);
    this.tower.add(this.crown, this.interior);
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(el);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointermove', this.onMove);
    dom.addEventListener('click', this.onClick);
    this.raf = requestAnimationFrame(this.frame);
  }

  // ---------------------------------------------------------------- public API

  setFloors(floors: FloorInfo[]): void {
    if (this.disposed) return;
    this.floors = floors;
    const required = Math.max(2, ...floors.map((f) => colsFor(f.agents.length)));
    const cols = colsForView(required, this.el.clientWidth || 800);
    const plan = floorPlan(cols);
    const footprintChanged = plan.width !== this.plan.width || plan.depth !== this.plan.depth;
    this.plan = plan;

    // Refresh the logical model first: this prunes conversations whose speaker/target left, so
    // nothing stale survives the geometry rebuild that may follow.
    this.talks.sync(
      floors.map((f) => ({ agents: f.agents.map((a, i) => ({ id: a.id, slot: plan.offices[i]!, status: a.status })) })),
    );
    // Notes waiting for an agent that no longer exists would otherwise sit around forever.
    for (const id of [...this.pendingNotices]) if (!this.talks.place(id[0])) this.pendingNotices.delete(id[0]);

    const key = JSON.stringify(floors.map((f) => [f.id, f.agents.map((a) => a.id), cols]));
    if (key !== this.structureKey) {
      this.structureKey = key;
      if (footprintChanged || !this.city.children.length) this.buildCity();
      this.buildTower();
      if (this.focused !== null && this.focused >= floors.length)
        this.focused = floors.length ? floors.length - 1 : null;
      this.applyFocus(false);
      return;
    }
    // Same topology: update the rendered views in place (plates only change when their key does).
    for (const f of floors) for (const a of f.agents) this.updateAgent(a);
    this.dropOrphanBubbles();
    this.flushPendingNotices();
  }

  /** Floor index to look into, or null for the whole tower. */
  focus(index: number | null): void {
    if (this.disposed) return;
    this.focused = index !== null && index >= 0 && index < this.floors.length ? index : null;
    this.applyFocus(true);
  }

  /**
   * `fromId` walks to `toId` on its floor and says `text`. `key` (a message/task id) makes the
   * call idempotent: replaying the same id while a floor is rebuilding never adds a second walk.
   */
  walk(fromId: string, toId: string, text: string, key?: string): void {
    if (this.disposed) return;
    const result = this.talks.walk(fromId, toId, text, key);
    if (result === 'notice') this.notify(toId, text, 'Message');
    // 'walk' when the floor is hidden only queues; it resumes when the floor is built.
  }

  /** A message from the user (or a task) arriving at an agent: a short note above its office. */
  notify(toId: string, text: string, title = 'You', key?: string): void {
    if (this.disposed || this.talks.remember(key)) return;
    const place = this.talks.place(toId);
    if (!place || place.status === 'exited') return;
    const view = this.agents.get(toId);
    if (view) {
      this.notice(view, text, title);
      return;
    }
    // Not rendered (hidden floor or between rebuilds): keep a short backlog, shown exactly once
    // when the agent's floor appears.
    const existing = this.pendingNotices.get(toId);
    const pending = existing ?? [];
    pending.push({ text, title });
    if (pending.length > 3) pending.shift();
    this.pendingNotices.set(toId, pending);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointermove', this.onMove);
    dom.removeEventListener('click', this.onClick);
    this.controls.dispose();
    this.clearInterior();
    for (const c of [...this.city.children]) {
      this.city.remove(c);
      disposeTree(c);
    }
    for (const c of [...this.tower.children]) {
      this.tower.remove(c);
      disposeTree(c);
    }
    this.cars = [];
    this.notices = [];
    this.talks.clear();
    this.pendingNotices.clear();
    this.renderer.dispose();
    dom.remove();
    // Shared materials/geometries outlive one scene only while another scene still uses them.
    releaseModels();
  }

  // ---------------------------------------------------------------- city

  private buildCity(): void {
    for (const c of [...this.city.children]) {
      this.city.remove(c);
      disposeTree(c);
    }
    this.cars = [];
    const { width, depth } = this.plan;
    const bw = width + 14; // block incl. sidewalk
    const bd = depth + 14;
    const road = 11;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), mat('#d7d9d6'));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    ground.receiveShadow = true;
    this.city.add(ground);

    const asphalt = mat('#4a4e55', { rough: 0.95 });
    const stripe = mat('#f4f4f0');
    const yellow = mat('#e8c547');
    const addPlane = (w: number, d: number, m: THREE.Material, x: number, z: number, y = 0) => {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), m);
      p.rotation.x = -Math.PI / 2;
      p.position.set(x, y, z);
      p.receiveShadow = true;
      this.city.add(p);
      return p;
    };
    // a 3x3 grid of blocks; roads between them
    const xs = [-(bw + road), 0, bw + road];
    const zs = [-(bd + road), 0, bd + road];
    for (const x of [-(bw / 2 + road / 2), bw / 2 + road / 2]) {
      addPlane(road, 600, asphalt, x, 0, 0.01);
      for (let z = -290; z < 290; z += 6) addPlane(0.25, 2.6, yellow, x, z, 0.02);
    }
    for (const z of [-(bd / 2 + road / 2), bd / 2 + road / 2]) {
      addPlane(600, road, asphalt, 0, z, 0.012);
      for (let x = -290; x < 290; x += 6) addPlane(2.6, 0.25, yellow, x, z, 0.022);
    }
    // crosswalks at the four corners of our block
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        const cx = sx * (bw / 2 + road / 2);
        const cz = sz * (bd / 2 + road / 2);
        for (let i = -4; i <= 4; i++) {
          addPlane(0.7, 3, stripe, cx + i * 1.1, cz - sz * (road / 2 + 2), 0.03);
          addPlane(3, 0.7, stripe, cx - sx * (road / 2 + 2), cz + i * 1.1, 0.03);
        }
      }
    // our block: sidewalk + plaza, trees and street lights around the tower
    addPlane(bw, bd, mat('#c9cbc6'), 0, 0, 0.005);
    let seed = 7;
    for (let x = -bw / 2 + 3; x <= bw / 2 - 3; x += 7) {
      for (const z of [-bd / 2 + 2.5, bd / 2 - 2.5]) {
        const t = tree(seed++);
        t.position.set(x, 0, z);
        this.city.add(t);
      }
    }
    for (const [x, z] of [
      [-bw / 2 + 1, -bd / 2 + 1],
      [bw / 2 - 1, bd / 2 - 1],
      [bw / 2 - 1, -bd / 2 + 1],
      [-bw / 2 + 1, bd / 2 - 1],
    ] as const) {
      const l = streetLight();
      l.position.set(x, 0, z);
      l.rotation.y = Math.atan2(-x, -z) - Math.PI / 2;
      this.city.add(l);
    }

    // neighbouring blocks: tall towers behind (north/west), low buildings and a park in front
    for (const bx of xs)
      for (const bz of zs) {
        if (bx === 0 && bz === 0) continue;
        const front = bx > 0 || bz > 0; // toward the default camera
        const h0 = hash(`${bx},${bz}`);
        addPlane(bw, bd, mat('#c9cbc6'), bx, bz, 0.005);
        if (bx > 0 && bz > 0) {
          // pocket park
          addPlane(bw - 4, bd - 4, mat('#7fb36a'), bx, bz, 0.02);
          for (let i = 0; i < 14; i++) {
            const t = tree(h0 + i * 31);
            t.position.set(
              bx + (((h0 >> i) % 100) / 100 - 0.5) * (bw - 8),
              0,
              bz + (((h0 >> (i + 3)) % 100) / 100 - 0.5) * (bd - 8),
            );
            this.city.add(t);
          }
          continue;
        }
        const n = 2 + (h0 % 2);
        for (let i = 0; i < n; i++) {
          const tw = (bw - 4) / n - 1.5;
          const td = bd - 6 - ((h0 >> (i + 1)) % 5);
          const th = front ? 6 + ((h0 >> (i + 2)) % 6) : 26 + ((h0 >> (i + 4)) % 60);
          const tx = bx - bw / 2 + 2 + tw / 2 + i * (tw + 1.5);
          this.city.add(this.towerBlock(tw, th, td, tx, bz, h0 + i * 17, front));
        }
      }

    // traffic loop around our block
    const rx = bw / 2 + road / 2 - 2.3;
    const rz = bd / 2 + road / 2 - 2.3;
    this.loop = [
      { x: -rx, z: -rz },
      { x: rx, z: -rz },
      { x: rx, z: rz },
      { x: -rx, z: rz },
      { x: -rx, z: -rz },
    ];
    this.loopLen = pathLength(this.loop);
    const colors = ['#f2c230', '#f2c230', '#f2c230', '#d8dde3', '#2f4b7c', '#f2c230', '#8c2f2f'];
    colors.forEach((c, i) => {
      const m = car(c);
      this.city.add(m);
      this.cars.push({ mesh: m, t: (i / colors.length) * this.loopLen, speed: 5 + (i % 3) });
    });
  }

  private towerBlock(w: number, h: number, d: number, x: number, z: number, seed: number, low: boolean): THREE.Group {
    const g = new THREE.Group();
    const bases = ['#7f8a96', '#a39486', '#6d7787', '#b4a99a', '#5f6b7a'];
    const tex = facadeTexture(seed, bases[seed % bases.length]!, low ? 0.15 : 0.3);
    tex.repeat.set(Math.max(1, w / 4), Math.max(1, h / 8));
    const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 });
    g.add(box(w, h, d, m, x, 0, z));
    if (!low && seed % 3 === 0) {
      // setback crown
      const t2 = facadeTexture(seed + 1, bases[(seed + 1) % bases.length]!, 0.3);
      t2.repeat.set(Math.max(1, w / 6), 2);
      g.add(box(w * 0.65, h * 0.18, d * 0.65, new THREE.MeshStandardMaterial({ map: t2 }), x, h, z));
      if (seed % 2) g.add(box(0.3, 6, 0.3, mat('#c9ced6', { metal: 0.6 }), x, h * 1.18, z));
    }
    if (low) g.add(box(w + 0.3, 0.5, d + 0.3, mat('#8f8578'), x, h, z)); // cornice
    // water tower on some roofs (a New York staple)
    if (seed % 4 === 1) {
      const wt = new THREE.Group();
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 2, 10), mat('#8a5a3c'));
      tank.position.y = 3.4;
      const roof = new THREE.Mesh(new THREE.ConeGeometry(1.25, 0.9, 10), mat('#5c4636'));
      roof.position.y = 4.85;
      wt.add(tank, roof);
      for (const [lx, lz] of [
        [-0.7, -0.7],
        [0.7, -0.7],
        [-0.7, 0.7],
        [0.7, 0.7],
      ] as const)
        wt.add(box(0.12, 2.4, 0.12, mat('#4a4f55'), lx, 0, lz));
      wt.position.set(x + w * 0.2, h + (low ? 0.5 : 0), z);
      g.add(wt);
    }
    return g;
  }

  // ---------------------------------------------------------------- tower

  private buildTower(): void {
    this.clearInterior();
    for (const g of this.exteriors) {
      this.tower.remove(g);
      disposeTree(g);
    }
    this.exteriors = [];
    for (const c of [...this.crown.children]) {
      this.crown.remove(c);
      disposeTree(c);
    }
    const { width, depth } = this.plan;
    // lobby with storefront glass, canopy and the building's sign
    const lobby = new THREE.Group();
    lobby.add(box(width + 0.4, 0.3, depth + 0.4, mat('#8c8f94'), 0, 0, 0));
    lobby.add(box(width, LOBBY_H - 0.3, depth, mat('#2b3a4a', { rough: 0.15, metal: 0.4 }), 0, 0.3, 0));
    for (let x = -width / 2; x <= width / 2; x += 3)
      lobby.add(box(0.18, LOBBY_H - 0.3, depth + 0.1, mat('#d6d1c7'), x, 0.3, 0));
    lobby.add(box(6, 0.25, 2.2, mat('#1d2228'), width / 2 - 8, 3.2, depth / 2 + 1.1));
    const sign = labelSprite([{ text: this.projectName || 'AgentBase', bold: true }], {
      bg: 'rgba(16,18,22,0.95)',
      scale: 1.2,
    });
    sign.material.depthTest = true; // part of the facade: hidden behind floors above it
    sign.position.set(width / 2 - 8, 3.6, depth / 2 + 1.4);
    lobby.add(sign);
    this.tower.add(lobby);
    this.exteriors.push(lobby);

    const total = Math.max(this.floors.length + EXTRA_FLOORS, 12);
    for (let k = 0; k < total; k++) {
      const g = new THREE.Group();
      const tenant = k < this.floors.length;
      const active = tenant && this.floors[k]!.agents.some((a) => a.status === 'working' || a.status === 'waiting');
      const tex = facadeTexture(hash(`floor${k}`), '#33465c', active ? 0.75 : tenant ? 0.35 : 0.2);
      tex.repeat.set(width / 3, 0.25);
      const fm = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.25, metalness: 0.3 });
      g.add(box(width, FLOOR_H - 0.25, depth, fm, 0, 0.25, 0));
      g.add(box(width + 0.25, 0.25, depth + 0.25, mat('#c8ccd2'), 0, 0, 0));
      g.position.y = floorY(k);
      g.userData.floor = tenant ? k : null;
      g.traverse((o) => (o.userData.floor = g.userData.floor));
      this.tower.add(g);
      this.exteriors.push(g);
    }
    // crown: setbacks and a spire
    const top = floorY(total);
    this.crown.add(box(width + 0.3, 0.4, depth + 0.3, mat('#c8ccd2'), 0, top, 0));
    this.crown.add(box(width * 0.7, 3.5, depth * 0.7, mat('#3a4d63', { rough: 0.3, metal: 0.3 }), 0, top + 0.4, 0));
    this.crown.add(box(width * 0.4, 3, depth * 0.4, mat('#c8ccd2'), 0, top + 3.9, 0));
    this.crown.add(box(0.35, 9, 0.35, mat('#d9dde3', { metal: 0.7, rough: 0.3 }), 0, top + 6.9, 0));
  }

  /**
   * Drops every render object of the focused floor, disposing the textures/materials/geometries
   * they own (shared cached resources are skipped). Conversation state is deliberately untouched.
   */
  private clearInterior(): void {
    // Notice sprites are children of the floor group: drop the references first so `disposeTree`
    // is their single owner (disposing them here too would release them twice).
    this.notices = [];
    for (const c of [...this.interior.children]) {
      this.interior.remove(c);
      disposeTree(c);
    }
    this.agents.clear();
    this.pickables = [];
    this.hovered = null;
    this.renderer.domElement.style.cursor = '';
  }

  private applyFocus(animate: boolean): void {
    const f = this.focused;
    // floors above the focused one are lifted away (cut-away view); the focused floor is
    // shown from inside; below stays as facade.
    this.exteriors.forEach((g, i) => {
      const k = i - 1; // index 0 is the lobby
      g.visible = f === null || k < f;
    });
    this.crown.visible = f === null;
    this.clearInterior();
    if (f !== null) this.buildInterior(f);
    const y = f === null ? floorY(Math.max(this.floors.length + EXTRA_FLOORS, 12)) * 0.45 : floorY(f) + 1;
    const target = new THREE.Vector3(0, y, 0);
    const zoom = f === null ? this.towerZoom() : this.floorZoom();
    this.sun.position.set(target.x + 40, target.y + 70, target.z + 25);
    this.sun.target.position.copy(target);
    if (!animate) {
      const off = this.camera.position.clone().sub(this.controls.target);
      this.controls.target.copy(target);
      this.camera.position.copy(target).add(off);
      this.camera.zoom = zoom;
      this.camera.updateProjectionMatrix();
      return;
    }
    this.tween = { from: this.controls.target.clone(), to: target, z0: this.camera.zoom, z1: zoom, t: 0 };
  }

  /** Zoom that fits the floor (times `k`) into the view. */
  private clampZoom(z: number): number {
    return Math.max(this.controls.minZoom, Math.min(this.controls.maxZoom, z));
  }

  /** Fits one floor, leaving room for the floor panel on the right. */
  private floorZoom(): number {
    const w = (this.el.clientWidth || 800) - 280;
    const h = this.el.clientHeight || 600;
    const span = this.plan.width + this.plan.depth; // iso footprint ~ (W + D) * 0.71 wide
    return this.clampZoom(Math.min(w / (span * 0.8), h / (span * 0.5 + 7)));
  }

  /** Fits the whole tower (with some skyline around it). */
  private towerZoom(): number {
    const w = (this.el.clientWidth || 800) - 280;
    const h = this.el.clientHeight || 600;
    const tall = floorY(Math.max(this.floors.length + EXTRA_FLOORS, 12)) + 13;
    const span = this.plan.width + this.plan.depth;
    return this.clampZoom(Math.min(w / (span * 1.6), h / (tall * 0.95 + span * 0.5 + 10)));
  }

  // ---------------------------------------------------------------- interior

  private buildInterior(k: number): void {
    const floor = this.floors[k];
    if (!floor) return;
    const { width, depth, lounge, core, offices } = this.plan;
    const g = new THREE.Group();
    g.position.y = floorY(k);
    this.interior.add(g);
    // slab and finishes
    g.add(box(width + 0.25, 0.25, depth + 0.25, mat('#c8ccd2'), 0, 0, 0));
    const lay = (w: number, d: number, m: THREE.Material, x: number, z: number) => {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), m);
      p.rotation.x = -Math.PI / 2;
      p.position.set(x, 0.26, z);
      p.receiveShadow = true;
      g.add(p);
      return p;
    };
    lay(width, 4, mat(PALETTE.floorTile, { rough: 0.5 }), 0, 0); // corridor
    lay(lounge.w, lounge.d, mat(PALETTE.floorWood, { rough: 0.6 }), lounge.x + lounge.w / 2, 0);
    lay(core.w, core.d, mat('#d4d7dc', { rough: 0.5 }), core.x + core.w / 2, 0);
    const y0 = 0.25;

    // exterior walls: tall with windows at the back (north, west), low sills at the front
    const wallM = mat(PALETTE.wall);
    const glassM = mat(PALETTE.glass, { opacity: 0.35, rough: 0.05, metal: 0.2 });
    const wallH = 3.1;
    g.add(box(width, 0.9, 0.2, wallM, 0, y0, -depth / 2));
    g.add(box(width, 1.7, 0.08, glassM, 0, y0 + 0.9, -depth / 2, false));
    g.add(box(width, 0.5, 0.2, wallM, 0, y0 + 2.6, -depth / 2));
    for (let x = -width / 2; x <= width / 2 + 0.01; x += 2.5)
      g.add(box(0.12, wallH, 0.24, mat(PALETTE.wallTrim), x, y0, -depth / 2));
    g.add(box(0.2, 0.9, depth, wallM, -width / 2, y0, 0));
    g.add(box(0.08, 1.7, depth, glassM, -width / 2, y0 + 0.9, 0, false));
    g.add(box(0.2, 0.5, depth, wallM, -width / 2, y0 + 2.6, 0));
    g.add(box(width, 0.45, 0.2, wallM, 0, y0, depth / 2)); // front sill (cut-away)
    g.add(box(0.2, 0.45, depth, wallM, width / 2, y0, 0));

    // lounge: sofas, coffee table, water cooler, plants, a kitchen counter
    const lx = lounge.x + lounge.w / 2;
    const s1 = sofa();
    s1.position.set(lx - 0.5, y0, -2.6);
    g.add(s1);
    const s2 = sofa('#8f9fb3');
    s2.position.set(lx - 0.5, y0, 2.4);
    s2.rotation.y = Math.PI;
    g.add(s2);
    const ct = coffeeTable();
    ct.position.set(lx - 0.5, y0, -0.1);
    g.add(ct);
    const rug = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 3.4), mat('#b65c4a'));
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(lx - 0.5, y0 + 0.02, -0.1);
    rug.receiveShadow = true;
    g.add(rug);
    const wc = waterCooler();
    wc.position.set(lounge.x + 0.6, y0, depth / 2 - 1.6);
    g.add(wc);
    g.add(box(0.6, 0.92, 3, mat('#e6e2da'), lounge.x + 0.5, y0, -depth / 2 + 2.3));
    g.add(box(0.62, 0.05, 3, mat('#3b3f47'), lounge.x + 0.5, y0 + 0.92, -depth / 2 + 2.3));
    for (const [px, pz, big] of [
      [lounge.x + 0.6, -depth / 2 + 0.6, true],
      [lounge.x + lounge.w - 0.6, -depth / 2 + 0.6, false],
      [lounge.x + lounge.w - 0.6, depth / 2 - 0.6, true],
    ] as const) {
      const p = plant(hash(`${px}${pz}`), big);
      p.position.set(px, y0, pz);
      g.add(p);
    }

    // elevator core
    const cx = core.x + core.w / 2;
    g.add(box(core.w - 0.6, 3, 0.3, mat('#d9dce1'), cx, y0, -depth / 2 + 3));
    g.add(box(core.w - 0.6, 3, 0.3, mat('#d9dce1'), cx, y0, depth / 2 - 3));
    for (const z of [-depth / 2 + 3.18, depth / 2 - 3.18]) {
      g.add(box(1.1, 2.3, 0.06, mat('#b8bfc8', { metal: 0.8, rough: 0.25 }), cx - 0.65, y0, z));
      g.add(box(1.1, 2.3, 0.06, mat('#b8bfc8', { metal: 0.8, rough: 0.25 }), cx + 0.65, y0, z));
    }
    const floorSign = labelSprite(
      [
        { text: `Floor ${k + 1}`, bold: true },
        { text: floor.name, color: '#c9cfd8' },
      ],
      { scale: 1.1 },
    );
    floorSign.position.set(cx, y0 + 3.2, 0);
    g.add(floorSign);

    // offices
    const partitionM = mat('#eeeae4');
    for (const slot of offices) {
      const info = floor.agents[slot.index];
      const ox = slot.x + slot.w / 2;
      const oz = slot.z + slot.d / 2;
      const fm = new THREE.MeshStandardMaterial({
        color: info ? (slot.index % 4 < 2 ? PALETTE.floorWood : PALETTE.carpet) : '#d9d6d0',
        roughness: 0.65,
      });
      const fl = lay(slot.w - 0.1, slot.d - 0.1, fm, ox, oz);
      // side partitions and the corridor glass with a door gap
      g.add(box(0.12, 2.5, slot.d, partitionM, slot.x, y0, oz));
      const cz = slot.door.z;
      const half = (slot.w - 1.1) / 2;
      g.add(box(half, 2.5, 0.06, glassM, slot.x + half / 2, y0, cz, false));
      g.add(box(half, 2.5, 0.06, glassM, slot.x + slot.w - half / 2, y0, cz, false));
      g.add(box(slot.w, 0.12, 0.1, mat(PALETTE.wallTrim), ox, y0 + 2.5, cz));
      const d = desk();
      d.group.position.set(slot.desk.x, y0, slot.desk.z);
      d.group.rotation.y = slot.row === 'north' ? 0 : Math.PI;
      g.add(d.group);
      const ch = chair(info ? '#2c3440' : '#8b93a1');
      ch.position.set(slot.seat.x, y0, slot.seat.z);
      ch.rotation.y = slot.facing;
      g.add(ch);
      const shelf = bookshelf(hash(info?.id ?? `empty${slot.index}`));
      shelf.position.set(slot.x + 0.35, y0, oz + (slot.row === 'north' ? -0.6 : 0.6));
      shelf.rotation.y = Math.PI / 2;
      g.add(shelf);
      const pl = plant(hash(info?.id ?? `p${slot.index}`));
      pl.position.set(slot.x + slot.w - 0.5, y0, slot.row === 'north' ? slot.z + 0.5 : slot.z + slot.d - 0.5);
      g.add(pl);

      if (!info) {
        d.screenMat.emissive.set('#000000');
        const vacant = labelSprite([{ text: 'Available office', color: '#9aa3ad' }], {
          scale: 0.8,
          bg: 'rgba(30,32,37,0.7)',
        });
        vacant.position.set(slot.door.x, y0 + 2.75, slot.door.z);
        g.add(vacant);
        continue;
      }
      fl.userData.sessionId = info.id;
      this.pickables.push(fl);
      const tex = screenTexture(info.color);
      d.screenMat.emissiveMap = tex;
      d.screenMat.needsUpdate = true;
      const p = person(hash(info.id), info.color);
      p.group.position.set(slot.seat.x, y0, slot.seat.z);
      p.group.rotation.y = slot.facing;
      g.add(p.group);
      const view: AgentView = {
        info,
        slot,
        person: p,
        screenMat: d.screenMat,
        screenTex: tex,
        floorMat: fm,
        plate: null,
        plateKey: '',
        marker: null,
        bubble: null,
        phase: (hash(info.id) % 100) / 10,
        lookAt: null,
        pending: this.pendingNotices.get(info.id) ?? [],
      };
      this.pendingNotices.delete(info.id);
      this.agents.set(info.id, view);
      this.updateAgent(info);
    }

    // Conversations that were in flight (or queued) are re-bound to the new geometry: paths
    // are recomputed from the new slots, and a mid-conversation bubble is recreated exactly once.
    this.talks.invalidatePaths(k);
    this.rebindTalks();
    this.flushPendingNotices();
  }

  private updateAgent(info: AgentInfo): void {
    const a = this.agents.get(info.id);
    if (!a) return;
    a.info = info;
    this.talks.setStatus(info.id, info.status);
    const parent = a.person.group.parent;
    const y0 = 0.25;
    const key = `${info.name}|${info.task}|${info.status}|${info.lead}|${info.paused}`;
    if (key !== a.plateKey && parent) {
      a.plateKey = key;
      this.dropPlate(a);
      const lines: { text: string; bold?: boolean; color?: string }[] = [
        { text: `${info.name}${info.lead ? '  ★ lead' : ''}`, bold: true },
      ];
      lines.push({
        text: info.paused ? 'paused' : info.task || STATUS_WORD[info.status],
        color: '#b9c0ca',
        bold: false,
      });
      a.plate = labelSprite(lines, { dot: STATUS_DOT[info.status], scale: 0.85 });
      a.plate.position.set(a.slot.door.x, y0 + 2.7, a.slot.door.z);
      parent.add(a.plate);
      this.dropMarker(a);
      if (info.status === 'waiting' || info.status === 'error') {
        a.marker = labelSprite([{ text: info.status === 'waiting' ? '!' : '×', bold: true, color: '#111' }], {
          bg: info.status === 'waiting' ? '#f5a524' : '#ef4444',
          scale: 0.9,
        });
        parent.add(a.marker);
      }
    }
    const away = info.status === 'exited';
    const walking = this.talks.countFor(info.id) > 0;
    a.person.group.visible = !away || walking;
    const screen: Record<SessionStatus, string> = {
      starting: '#cfe0ff',
      working: '#ffffff',
      waiting: '#ffc970',
      idle: '#5d6b80',
      error: '#ff7a7a',
      exited: '#000000',
    };
    a.screenMat.emissive.set(screen[info.status]);
    a.floorMat.color.set(away ? '#bdb8b0' : a.slot.index % 4 < 2 ? PALETTE.floorWood : PALETTE.carpet);
  }

  private dropPlate(a: AgentView): void {
    if (!a.plate) return;
    a.plate.parent?.remove(a.plate);
    disposeSprite(a.plate);
    a.plate = null;
  }

  private dropMarker(a: AgentView): void {
    if (!a.marker) return;
    a.marker.parent?.remove(a.marker);
    disposeSprite(a.marker);
    a.marker = null;
  }

  private dropBubble(a: AgentView): void {
    if (!a.bubble) return;
    a.bubble.parent?.remove(a.bubble);
    disposeSprite(a.bubble);
    a.bubble = null;
  }

  private notice(b: AgentView, text: string, title: string): void {
    const parent = b.person.group.parent;
    if (!parent) return;
    // A floor can be rebuilt several times in a row; at most one user-note may hang above an
    // office, or a burst of messages would stack bubbles on top of each other.
    for (let i = this.notices.length - 1; i >= 0; i--) {
      const n = this.notices[i]!;
      if (n.owner !== b.info.id) continue;
      n.sprite.parent?.remove(n.sprite);
      disposeSprite(n.sprite);
      this.notices.splice(i, 1);
    }
    const sp = labelSprite(
      [
        { text: title, bold: true, color: '#9cc8ff' },
        { text: text.replace(/\s+/g, ' ').trim(), color: '#ffffff' },
      ],
      { tail: true, maxChars: 42, scale: 0.85 },
    );
    sp.position.set(b.slot.desk.x, 0.25 + 3.1, b.slot.desk.z);
    sp.renderOrder = 12; // speech above name plates
    parent.add(sp);
    this.notices.push({ sprite: sp, until: performance.now() + 5000, owner: b.info.id });
  }

  private flushPendingNotices(): void {
    for (const view of this.agents.values()) {
      if (!view.pending.length) continue;
      for (const n of view.pending.splice(0)) this.notice(view, n.text, n.title);
    }
  }

  // ---------------------------------------------------------------- talks

  /** Detach bubbles whose conversation is no longer talking (e.g. it just ended). */
  private dropOrphanBubbles(): void {
    for (const view of this.agents.values()) {
      const talk = this.talks.talkFor(view.info.id);
      if (view.bubble && (!talk || talk.phase !== 'talk')) this.dropBubble(view);
    }
  }

  /** Re-attach in-flight conversations of the freshly built floor to its new geometry. */
  private rebindTalks(): void {
    for (const [id, view] of this.agents) {
      const talk = this.talks.talkFor(id);
      this.dropBubble(view);
      view.lookAt = null;
      if (!talk) continue;
      const pose = this.talks.poseFor(id);
      if (!pose) {
        // The target is not on this floor anymore: end safely.
        this.talks.abort(id);
        continue;
      }
      view.person.group.position.set(pose.p.x, 0.25, pose.p.z);
      view.person.group.rotation.y = pose.heading;
      if (talk.phase === 'talk') {
        this.talks.graceTalk(id, performance.now());
        this.showBubble(view, talk.text, pose.p);
        const heading = this.talks.talkHeading(id);
        const host = this.agents.get(talk.toId);
        if (host && heading !== null) host.lookAt = heading;
      } else {
        const host = this.agents.get(talk.toId);
        if (host) host.lookAt = null;
      }
    }
  }

  private showBubble(view: AgentView, text: string, at: Pt): void {
    if (view.bubble) return; // never stack: the view owns at most one speech bubble
    const parent = view.person.group.parent;
    if (!parent) return;
    const sp = labelSprite([{ text: text.replace(/\s+/g, ' ').trim() }], {
      tail: true,
      maxChars: 46,
      scale: 0.85,
    });
    sp.position.set(at.x, 0.25 + 2.2, at.z);
    sp.renderOrder = 12; // speech above name plates
    parent.add(sp);
    view.bubble = sp;
  }

  // ---------------------------------------------------------------- animation

  private frame = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    if (document.hidden) return; // keep the loop alive, but do not advance state
    const dt = Math.min(0.05, this.clock.getDelta());
    const now = performance.now();
    const t = now / 1000;

    if (this.tween) {
      const tw = this.tween;
      tw.t = Math.min(1, tw.t + dt / 0.9);
      const e = tw.t < 0.5 ? 4 * tw.t ** 3 : 1 - (-2 * tw.t + 2) ** 3 / 2;
      const off = this.camera.position.clone().sub(this.controls.target);
      this.controls.target.lerpVectors(tw.from, tw.to, e);
      this.camera.position.copy(this.controls.target).add(off);
      this.camera.zoom = tw.z0 + (tw.z1 - tw.z0) * e;
      this.camera.updateProjectionMatrix();
      if (tw.t >= 1) this.tween = null;
    }

    for (const c of this.cars) {
      c.t = (c.t + c.speed * dt) % this.loopLen;
      const at = along(this.loop, c.t);
      c.mesh.position.set(at.p.x, 0.02, at.p.z);
      c.mesh.rotation.y = at.heading - Math.PI / 2;
    }

    for (const a of this.agents.values()) this.animateAgent(a, dt, t, now);

    this.notices = this.notices.filter((n) => {
      if (now < n.until) {
        n.sprite.position.y += dt * 0.05;
        return true;
      }
      n.sprite.parent?.remove(n.sprite);
      disposeSprite(n.sprite);
      return false;
    });

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  private animateAgent(a: AgentView, dt: number, t: number, now: number): void {
    const p = a.person;
    const st = a.info.status;
    const y0 = 0.25;
    if (st === 'working') a.screenTex.offset.y = (a.screenTex.offset.y + dt * 0.12) % 1;

    // Advance the logical conversation; the renderer only reacts to its transitions.
    const events = this.talks.step(a.info.id, dt, now);
    let walking = !!this.talks.talkFor(a.info.id);
    for (const e of events) {
      if (e.kind === 'talk') {
        this.showBubble(a, this.talks.talkFor(a.info.id)?.text ?? '', e.at);
        p.group.rotation.y = e.heading;
        const host = this.agents.get(e.toId);
        const heading = this.talks.talkHeading(a.info.id);
        if (host && heading !== null) host.lookAt = heading;
      } else if (e.kind === 'back' || e.kind === 'done' || e.kind === 'gone') {
        this.dropBubble(a);
        const talk = this.talks.talkFor(a.info.id);
        const host = talk ? this.agents.get(talk.toId) : null;
        if (host) host.lookAt = null;
        if (e.kind === 'gone') walking = false;
      }
    }
    walking = walking && !!this.talks.talkFor(a.info.id);

    if (!walking) {
      // seated at the desk
      p.group.visible = st !== 'exited';
      p.group.position.set(a.slot.seat.x, y0, a.slot.seat.z);
      p.group.rotation.y = a.lookAt ?? a.slot.facing;
      p.body.position.y = -0.33;
      p.legL.rotation.x = p.legR.rotation.x = -Math.PI / 2;
      const typing = st === 'working' && !a.info.paused;
      const ph = t * 9 + a.phase;
      p.armL.rotation.x = typing ? -1.05 + Math.sin(ph) * 0.12 : -0.35;
      p.armR.rotation.x = typing
        ? -1.05 + Math.sin(ph + 2.1) * 0.12
        : st === 'waiting'
          ? -2.7 + Math.sin(t * 4) * 0.15
          : -0.35;
      p.body.rotation.x = st === 'idle' ? -0.12 : 0;
      p.head.rotation.y = st === 'idle' ? Math.sin(t * 0.5 + a.phase) * 0.5 : 0;
      if (a.marker) {
        a.marker.visible = true;
        a.marker.position.set(a.slot.seat.x, y0 + 2.05 + Math.sin(t * 3) * 0.06, a.slot.seat.z);
      }
      return;
    }

    const pose = this.talks.poseFor(a.info.id);
    if (!pose) {
      p.group.visible = st !== 'exited';
      return;
    }
    p.group.visible = true;
    if (a.marker) a.marker.visible = false;
    p.group.position.set(pose.p.x, y0, pose.p.z);
    p.group.rotation.y = pose.heading;
    if (pose.walking) {
      p.body.position.y = Math.abs(Math.sin(pose.dist * 3.4)) * 0.04;
      const s = Math.sin(pose.dist * 3.4);
      p.legL.rotation.x = s * 0.55;
      p.legR.rotation.x = -s * 0.55;
      p.armL.rotation.x = -s * 0.45;
      p.armR.rotation.x = s * 0.45;
      p.body.rotation.x = 0;
    } else {
      // talking at the other desk
      p.body.position.y = 0;
      p.legL.rotation.x = p.legR.rotation.x = 0;
      p.armR.rotation.x = -0.6 + Math.sin(t * 6) * 0.35;
      p.armL.rotation.x = -0.1;
    }
  }

  // ---------------------------------------------------------------- input

  private resize(): void {
    if (this.disposed) return;
    const w = this.el.clientWidth || 1;
    const h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.left = -w / 2;
    this.camera.right = w / 2;
    this.camera.top = h / 2;
    this.camera.bottom = -h / 2;
    this.camera.updateProjectionMatrix();
    // A wider/narrower window fits a different number of office columns. Re-flowing the plan
    // rebuilds the tower (conversations resume on the new layout), so only do it when the count
    // actually changed — not on every resize frame.
    if (!this.floors.length) return;
    const required = Math.max(2, ...this.floors.map((f) => colsFor(f.agents.length)));
    const cols = colsForView(required, w);
    if (cols !== this.plan.cols) this.setFloors(this.floors);
  }

  private hit(e: PointerEvent | MouseEvent): THREE.Intersection | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = this.focused === null ? this.exteriors : this.pickables;
    return this.raycaster.intersectObjects(targets, true)[0] ?? null;
  }

  private onMove = (e: PointerEvent): void => {
    if (this.disposed) return;
    const h = this.hit(e);
    const dom = this.renderer.domElement;
    if (this.hovered) {
      this.hovered.emissive.set('#000000');
      this.hovered = null;
    }
    if (!h) {
      dom.style.cursor = '';
      return;
    }
    if (this.focused === null) {
      dom.style.cursor = typeof h.object.userData.floor === 'number' ? 'pointer' : '';
      return;
    }
    const m = (h.object as THREE.Mesh).material as THREE.MeshStandardMaterial;
    if (h.object.userData.sessionId) {
      m.emissive.set('#2a3a2f');
      this.hovered = m;
      dom.style.cursor = 'pointer';
    }
  };

  private onClick = (e: MouseEvent): void => {
    if (this.disposed) return;
    const h = this.hit(e);
    if (!h) return;
    if (this.focused === null) {
      const k = h.object.userData.floor;
      if (typeof k === 'number') this.cb.onPickFloor(k);
      return;
    }
    const id = h.object.userData.sessionId as string | undefined;
    if (id) this.cb.onPickAgent(id);
  };
}
