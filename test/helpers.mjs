// Shared headless test helpers: stubs the browser global the library expects,
// and instruments three.js dispose() so tests can assert GPU resource release.
import './register-hook.mjs';
import * as THREE from 'three';
import { Group } from 'three';

const disposed = new WeakSet();
const disposeEvents = [];

function instrumentDispose() {
  for (const Ctor of [THREE.BufferGeometry, THREE.Material, THREE.Texture]) {
    const orig = Ctor.prototype.dispose;
    Ctor.prototype.dispose = function () {
      disposed.add(this);
      disposeEvents.push({ ctor: Ctor.name, type: this.type, obj: this });
      return orig.call(this);
    };
  }
}
instrumentDispose();

export const isDisposed = o => !!o && disposed.has(o);

// Flush kapsule's 1ms-debounced update cycle and let microtasks settle.
export const nextUpdate = (ms = 20) => new Promise(r => setTimeout(r, ms));

export async function createGraph() {
  const { default: ForceGraphKapsule } = await import('../src/forcegraph-kapsule.js');
  const scene = new Group();
  const graph = ForceGraphKapsule()(scene);
  await nextUpdate(); // let initial default-prop digest settle
  return { graph, scene };
}

// Recursively collect the geometries/materials currently used by scene objects.
export function liveResources(scene) {
  const geometries = new Set();
  const materials = new Set();
  scene.traverse(obj => {
    if (obj.geometry) geometries.add(obj.geometry);
    if (obj.material) {
      (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach(m => materials.add(m));
    }
  });
  return { geometries, materials };
}

// True when every geometry/material still referenced in the scene is non-disposed.
export function allLiveResourcesIntact(scene) {
  const { geometries, materials } = liveResources(scene);
  for (const g of geometries) if (isDisposed(g)) return false;
  for (const m of materials) if (isDisposed(m)) return false;
  return true;
}

export function countByType(scene) {
  const counts = {};
  scene.traverse(o => {
    const key = o.__linkThreeObjType || o.__graphObjType || o.type;
    counts[key] = (counts[key] || 0) + 1;
  });
  return counts;
}

// Find scene top-level objects of a given graph type.
export function objectsOfType(scene, type) {
  return scene.children.filter(o =>
    (o.__linkThreeObjType || o.__graphObjType) === type
  );
}

export { THREE, disposeEvents };
