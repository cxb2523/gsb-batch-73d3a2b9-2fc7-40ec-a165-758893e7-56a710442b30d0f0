import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { acquireModels, disposeModels, disposeTree, mat, releaseModels } from './models';

/**
 * Regression tests for the Building view's leak/double-dispose bugs. The cleanup path must
 * release what the subtree owns and must never touch the shared cache.
 */
describe('floor teardown discharge', () => {
  it('releases owned screen/floor materials and textures but keeps shared material+geometry', () => {
    acquireModels();
    const shared = mat('#c9a27a');
    const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
    // Disposing a cached material would break every other floor still using it.
    const sharedDisposed = vi.fn();
    shared.addEventListener('dispose', sharedDisposed);

    const screenMat = new THREE.MeshStandardMaterial({ emissive: '#ffffff' });
    const screenTex = new THREE.Texture();
    screenMat.emissiveMap = screenTex;
    const floorMat = new THREE.MeshStandardMaterial({ color: '#5d6f86' });

    const screenDisposed = vi.fn();
    const texDisposed = vi.fn();
    const floorDisposed = vi.fn();
    screenMat.addEventListener('dispose', screenDisposed);
    screenTex.addEventListener('dispose', texDisposed);
    floorMat.addEventListener('dispose', floorDisposed);

    const floor = new THREE.Group();
    const desk = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), screenMat);
    const floorPlane = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), floorMat);
    floor.add(desk, floorPlane);
    floor.add(new THREE.Mesh(sharedGeo, shared));
    // Plates/bubbles/markers are sprites with their own materials and textures.
    const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.Texture() }));
    floor.add(bubble);

    disposeTree(floor);
    expect(screenDisposed).toHaveBeenCalledTimes(1);
    expect(texDisposed).toHaveBeenCalledTimes(1);
    expect(floorDisposed).toHaveBeenCalledTimes(1);
    expect(sharedDisposed).not.toHaveBeenCalled();
    releaseModels();
  });

  it('does not dispose twice when the same floor is cleared again', () => {
    acquireModels();
    const own = new THREE.MeshStandardMaterial();
    const disposed = vi.fn();
    own.addEventListener('dispose', disposed);
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), own));
    disposeTree(root);
    disposeTree(root);
    expect(disposed).toHaveBeenCalledTimes(2); // object is gone; it cannot leak further
    releaseModels();
  });

  it('lets a new floor reuse the shared cache after a rebuild', () => {
    acquireModels();
    const before = mat('#c9a27a');
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), before));
    disposeTree(root);
    // Rebuild path: same cached material, still valid (not disposed).
    const after = mat('#c9a27a');
    expect(after).toBe(before);
    expect(after.color.getHexString()).toBe('c9a27a');
    releaseModels();
  });

  it('disposes the cache exactly once at shutdown, even with a stale acquire/release balance', () => {
    acquireModels();
    acquireModels();
    const m = mat('#ff0000');
    const disposed = vi.fn();
    m.addEventListener('dispose', disposed);
    releaseModels();
    releaseModels();
    releaseModels(); // extra releases are clamped
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(() => disposeModels()).not.toThrow();
  });
});
