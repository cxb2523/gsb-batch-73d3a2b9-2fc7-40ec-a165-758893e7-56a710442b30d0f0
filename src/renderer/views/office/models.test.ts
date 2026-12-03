import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  acquireModels,
  box,
  disposeModels,
  disposeTree,
  isSharedMaterial,
  mat,
  modelUserCount,
  releaseModels,
} from './models';

describe('shared model resources', () => {
  // Make sure the process-wide cache starts clean, even if an earlier test left it populated.
  beforeEach(() => {
    while (modelUserCount() > 0) releaseModels();
  });

  it('caches materials and geometries and disposes them only with the last owner', () => {
    const a = mat('#ff0000');
    const b = mat('#ff0000');
    expect(a).toBe(b);
    const g1 = box(1, 1, 1, a).geometry;
    const g2 = box(1, 1, 1, a).geometry;
    expect(g1).toBe(g2);
    expect(isSharedMaterial(a)).toBe(true);

    // Two scenes hold the cache: releasing one must keep the shared material alive.
    acquireModels();
    acquireModels();
    const disposed = vi.fn();
    a.addEventListener('dispose', disposed);
    releaseModels();
    expect(disposed).not.toHaveBeenCalled();
    expect(isSharedMaterial(a)).toBe(true);
    releaseModels();
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(isSharedMaterial(a)).toBe(false);
  });

  it('does not dispose shared resources when clearing a subtree', () => {
    acquireModels();
    const shared = mat('#00ff00');
    const sharedGeo = box(2, 2, 2, shared).geometry;
    const dispose = vi.fn();
    const geoDispose = vi.fn();
    shared.addEventListener('dispose', dispose);
    sharedGeo.addEventListener('dispose', geoDispose);

    const ownMat = new THREE.MeshStandardMaterial({ color: '#123456' });
    const ownTex = new THREE.Texture();
    ownMat.map = ownTex;
    const ownMatDispose = vi.fn();
    const ownTexDispose = vi.fn();
    ownMat.addEventListener('dispose', ownMatDispose);
    ownTex.addEventListener('dispose', ownTexDispose);

    const root = new THREE.Group();
    root.add(new THREE.Mesh(sharedGeo, shared));
    const ownGeo = new THREE.BoxGeometry(1, 1, 1);
    const ownGeoDispose = vi.fn();
    ownGeo.addEventListener('dispose', ownGeoDispose);
    root.add(new THREE.Mesh(ownGeo, ownMat));
    // A sprite also lives in the floor; its shared quad geometry is module-level and must live.
    root.add(new THREE.Sprite(new THREE.SpriteMaterial()));

    disposeTree(root);
    // Shared material + geometry survive (other floors/city still use them).
    expect(dispose).not.toHaveBeenCalled();
    expect(geoDispose).not.toHaveBeenCalled();
    // Owned resources are released, and a material's texture goes with it.
    expect(ownMatDispose).toHaveBeenCalledTimes(1);
    expect(ownTexDispose).toHaveBeenCalledTimes(1);
    expect(ownGeoDispose).toHaveBeenCalledTimes(1);
    // Calling again is safe: the shared material is not disposed, and owned resources attached
    // to the same (already detached) subtree are simply not disposed a second time.
    disposeTree(root);
    expect(ownMatDispose).toHaveBeenCalledTimes(2); // Three fires the event on every .dispose()
    expect(ownTexDispose).toHaveBeenCalledTimes(2);

    releaseModels();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('disposes a material texture exactly once even when several meshes share the material', () => {
    acquireModels();
    const m = new THREE.MeshStandardMaterial();
    const tex = new THREE.Texture();
    m.map = tex;
    const matDispose = vi.fn();
    const texDispose = vi.fn();
    m.addEventListener('dispose', matDispose);
    tex.addEventListener('dispose', texDispose);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const geoDispose = vi.fn();
    geo.addEventListener('dispose', geoDispose);
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geo, m), new THREE.Mesh(geo, m));
    disposeTree(root);
    expect(matDispose).toHaveBeenCalledTimes(1);
    expect(texDispose).toHaveBeenCalledTimes(1);
    expect(geoDispose).toHaveBeenCalledTimes(1);
    releaseModels();
  });

  it('keeps the cache usable after a release when another user still needs it', () => {
    acquireModels();
    acquireModels();
    const m1 = mat('#abcdef');
    releaseModels();
    const m2 = mat('#abcdef');
    expect(m2).toBe(m1); // cache not cleared while a user remains
    expect(m2.color.getHexString()).toBe('abcdef');
    releaseModels();
  });

  it('does not dispose shared resources when the whole cache is disposed explicitly', () => {
    acquireModels();
    const m = mat('#101010');
    const disposed = vi.fn();
    m.addEventListener('dispose', disposed);
    releaseModels();
    expect(disposed).toHaveBeenCalledTimes(1);
    // A later scene starts from an empty cache.
    acquireModels();
    expect(mat('#101010')).not.toBe(m);
    releaseModels();
  });
});

describe('disposeTree guards', () => {
  it('ignores an unattached material-less object', () => {
    acquireModels();
    const root = new THREE.Group();
    root.add(new THREE.Object3D());
    disposeTree(root);
    releaseModels();
    disposeModels();
  });
});
