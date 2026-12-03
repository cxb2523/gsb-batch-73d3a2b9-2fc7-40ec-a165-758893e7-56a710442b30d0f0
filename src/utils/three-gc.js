// Garbage collection helpers for three.js scene objects.
//
// The graph reuses geometries/materials across many visible objects (spheres
// indexed by size, cylinder/line materials indexed by color, user-provided
// resources shared via nodeThreeObject/linkThreeObject/linkMaterial). A plain
// `dispose()` on object removal would therefore destroy GPU resources still
// referenced by surviving objects, turning them black or breaking rendering.
//
// `resourceTracker` solves this with ownership tracking: every binding between
// a scene object (owner) and a geometry/material is registered while syncing.
// Resources are only disposed once their last tracked owner releases them.

const disposeMaterial = material => {
  if (!material) return;
  if (Array.isArray(material)) {
    material.forEach(disposeMaterial);
    return;
  }
  if (material.map) { material.map.dispose(); }
  material.dispose();
};

// Dispose a tracked resource regardless of its kind (geometry, material or
// standalone texture).
const disposeResource = resource => {
  if (resource && resource.isMaterial) {
    disposeMaterial(resource);
  } else if (resource && typeof resource.dispose === 'function') {
    resource.dispose();
  }
};

const createResourceTracker = () => {
  // resource -> Set of owner Object3D instances currently referencing it
  const owners = new Map();

  // While a sync batch is open, (resource, owner) release requests are queued
  // instead of applied immediately. DataBindMapper builds new objects before
  // removing stale ones, so an immediate release could see a transient
  // zero-owner moment and dispose a resource that the new object graph re-uses
  // in the very same update. Flushing after the whole sync keeps only the
  // final ownership state.
  let pendingReleases = null;

  const entriesFor = resource => {
    let entry = owners.get(resource);
    if (!entry) {
      entry = new Set();
      owners.set(resource, entry);
    }
    return entry;
  };

  const applyRelease = (resource, owner) => {
    const entry = owners.get(resource);
    if (!entry) return;
    entry.delete(owner);
    if (!entry.size) {
      owners.delete(resource);
      disposeResource(resource);
    }
  };

  return {
    // Record that `owner` references `resource`. No-op for falsy resources.
    track(resource, owner) {
      if (!resource) return resource;
      if (Array.isArray(resource)) {
        resource.forEach(r => this.track(r, owner));
        return resource;
      }
      entriesFor(resource).add(owner);
      return resource;
    },

    // Open a sync batch: releases are deferred until flushSync() is called.
    beginSync() {
      pendingReleases = [];
    },

    // Apply every deferred release against the final ownership state, then
    // dispose resources that ended up with no owner.
    flushSync() {
      if (!pendingReleases) return;
      const queued = pendingReleases;
      pendingReleases = null;
      queued.forEach(([resource, owner]) => applyRelease(resource, owner));
    },

    // Remove a single owner->resource binding, disposing the resource when no
    // tracked owner references it anymore. Deferred inside a sync batch.
    release(resource, owner) {
      if (!resource) return;
      if (Array.isArray(resource)) {
        resource.forEach(r => this.release(r, owner));
        return;
      }
      if (pendingReleases) {
        pendingReleases.push([resource, owner]);
      } else {
        applyRelease(resource, owner);
      }
    },

    // Swap the resource bound to `owner`, tracking the new one and releasing
    // the previous one (disposed only if no other owner still uses it). Safe
    // to call when the reference does not actually change.
    replace(prevResource, nextResource, owner) {
      if (prevResource === nextResource) return nextResource;
      this.release(prevResource, owner);
      this.track(nextResource, owner);
      return nextResource;
    },

    // Transfer ownership of every geometry/material referenced by `obj` (and
    // its subtree) from `oldOwner` to `newOwner`. Three.js only allows a single
    // parent per Object3D, so a custom object returned for several data items
    // gets re-parented to the latest consumer: its resource ownership must
    // follow it, otherwise the stale owner could release the shared resources
    // out from under the object on removal.
    reparentObject(obj, newOwner, oldOwner) {
      if (!obj) return;
      const move = child => {
        if (child.geometry) {
          if (oldOwner) this.release(child.geometry, oldOwner);
          this.track(child.geometry, newOwner);
        }
        if (child.material) {
          if (oldOwner) this.release(child.material, oldOwner);
          this.track(child.material, newOwner);
        }
        (child.children || []).forEach(move);
      };
      move(obj);
    },

    // Release every resource binding held by an owner subtree. Used when an
    // object leaves the scene. Shared resources stay alive while any other
    // visible object keeps referencing them.
    releaseObject(obj) {
      if (!obj) return;
      this.release(obj.geometry, obj);
      this.release(obj.material, obj);
      if (obj.texture) {
        // textures attached directly to an object rather than a material
        this.release(obj.texture, obj);
      }
      (obj.children || []).forEach(child => this.releaseObject(child));
    },

    // Forget all tracked bindings without disposing anything (e.g. teardown
    // where the renderer itself is being discarded).
    clear() {
      owners.clear();
      pendingReleases = null;
    }
  };
};

// Unconditionally dispose the GPU resources of an isolated object subtree.
// Used as the default ThreeDigest teardown strategy when no shared-resource
// tracker is supplied. The graph kapsule always injects the tracked variant.
const deallocate = obj => {
  if (obj.geometry) { obj.geometry.dispose(); }
  if (obj.material) { disposeMaterial(obj.material); }
  if (obj.texture) { obj.texture.dispose(); }
  if (obj.children) { obj.children.forEach(deallocate); }
};

export { createResourceTracker, disposeMaterial, deallocate };
