import { getComponentConfig, applyCommonStyles } from '../components/registry.js';
import { state, getObjects, getObjectById } from './state.js';
import { getRotatedBounds } from './utils.js';

// DOM Cache Map: object id -> root DOM element of that object's component.
// The map is a flat index over the *mounted tree*: every container root and
// every descendant root (group children, tab content nodes, ...) is cached
// under its own id. Lifecycle operations must therefore stay consistent for
// the whole subtree, not just for the top-level object that culling evaluates.
const elementCache = new Map();

const CANVAS_LAYER_ID = 'canvas-objects-layer';

function getCanvasLayer() {
  return document.getElementById(CANVAS_LAYER_ID);
}

/**
 * Builds a safe attribute selector for an object id. Object ids are UUIDs in
 * practice; the quote escape keeps this robust for imported/seeded ids too.
 */
function dataIdSelector(id) {
  return `[data-id="${String(id).replace(/["\\]/g, '\\$&')}"]`;
}

/**
 * Returns the live DOM element for an object ID from the cache or the canvas
 * layer. Cached nodes are only accepted while still connected to the document:
 * a detached subtree (an ancestor was removed without a cascade cleanup) must
 * never be returned as if it were mounted, otherwise stale nodes get patched
 * or re-appended and the next rebuild can duplicate nodes.
 *
 * Lookup is scoped to the canvas objects layer because other UI (e.g. the
 * layers panel rows) also uses data-id attributes.
 */
export function getElementByObjectId(id) {
  const cached = elementCache.get(id);
  if (cached) {
    if (cached.isConnected) return cached;
    // Stale entry pointing at a detached node: drop it and re-resolve below.
    elementCache.delete(id);
  }

  const layer = getCanvasLayer();
  const root = layer || document;
  const el = root.querySelector(dataIdSelector(id));
  if (el && el.classList && el.classList.contains('wc-component')) {
    elementCache.set(id, el);
    return el;
  }
  return null;
}

/**
 * Returns the ids of every object in the subtree rooted at `rootId`.
 * Relationships are resolved from both sides of the parent/child model:
 *   - the container's declared `childIds` (used by recursive mounting),
 *   - every object whose `parentId` points at an ancestor.
 * The reverse links matter for delete/ungroup event ordering, where the
 * parent record may already have been removed or children re-parented while
 * the render coordinator still has to invalidate their cache entries.
 */
export function collectSubtreeIds(rootId, pageObjects = getObjects()) {
  const ids = new Set();
  const queue = [rootId];

  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined || id === null || ids.has(id)) continue;
    ids.add(id);

    const obj = pageObjects.find((o) => o.id === id);
    if (obj && Array.isArray(obj.childIds)) {
      obj.childIds.forEach((cid) => {
        if (!ids.has(cid)) queue.push(cid);
      });
    }

    // Reverse parent links (covers children whose container id is not
    // reachable through childIds, e.g. immediately after a delete mutation).
    for (const o of pageObjects) {
      if (o.parentId === id && !ids.has(o.id)) {
        queue.push(o.id);
      }
    }
  }

  return Array.from(ids);
}

/**
 * Completely clears the DOM cache and removes all components from the canvas.
 */
export function clearCanvasDOM() {
  const container = getCanvasLayer();
  if (container) container.innerHTML = '';
  elementCache.clear();
}

/**
 * Removes any existing canvas node/cache entry for a single id before a fresh
 * mount. This makes mountObject idempotent: when a selection is grouped, the
 * children were previously mounted as top-level objects in the same layer and
 * must not remain as duplicate nodes after the group subtree is built.
 */
function discardExistingElement(id) {
  const cached = elementCache.get(id);
  if (cached) {
    if (cached.isConnected) cached.remove();
    elementCache.delete(id);
  }

  const layer = getCanvasLayer();
  const existing = layer ? layer.querySelector(dataIdSelector(id)) : null;
  if (existing && existing !== cached) {
    existing.remove();
  }
}

/**
 * Mounts (renders and appends) a single object and its children recursively.
 * Every object in the subtree is registered in elementCache. A fresh subtree
 * is always built from the current state, and any prior node for the same id
 * is discarded first so re-entry after culling never leaves duplicates.
 */
export function mountObject(obj, pageObjects, parentEl = null) {
  const config = getComponentConfig(obj.type);
  if (!config) {
    console.warn(`No component configuration found for type: ${obj.type}`);
    return null;
  }

  // Guarantee at most one live root per object id in the canvas layer.
  discardExistingElement(obj.id);

  // Create root element
  const el = config.render(obj);
  elementCache.set(obj.id, el);

  // Apply common position/visual styles
  const parentObj = obj.parentId ? pageObjects.find((o) => o.id === obj.parentId) : null;
  applyCommonStyles(obj, el, parentObj);

  // If this is a container (group, tabs, table, etc.) and has children, mount them
  if (obj.childIds && obj.childIds.length > 0) {
    // Find container element inside el where children should go (e.g. content pane for tabs, or root for group)
    let childContainer = el;
    if (obj.type === 'tabs') {
      childContainer = el.querySelector('.wc-tabs-content') || el;
    }

    obj.childIds.forEach((cid) => {
      const childObj = pageObjects.find((o) => o.id === cid);
      if (childObj) {
        mountObject(childObj, pageObjects, childContainer);
      }
    });
  }

  // Append to parent or objects layer
  if (parentEl) {
    parentEl.appendChild(el);
  } else {
    const mainContainer = getCanvasLayer();
    if (mainContainer) mainContainer.appendChild(el);
  }

  return el;
}

/**
 * Unmounts an object together with its ENTIRE subtree.
 *
 * The container root removal detaches all descendant DOM nodes in one step;
 * additionally every subtree id is removed from elementCache so no orphan
 * entries point at detached nodes. Subtree membership is derived from three
 * complementary sources:
 *   1. the logical parent/child model (childIds + parentId links),
 *   2. the actual DOM containment inside the root element (authoritative for
 *      whatever is currently mounted, including post-ungroup event ordering),
 *   3. defensive cache/DOM cleanup for any lingering root of a subtree id.
 *
 * Returns the ids whose cache entries were invalidated.
 */
export function unmountObject(id) {
  const subtreeIds = new Set(collectSubtreeIds(id));

  // Resolve the current root before removal (getter validates connectivity).
  const rootEl = getElementByObjectId(id);

  if (rootEl) {
    // Every mounted component root nested inside the container carries a
    // data-id and a cache entry. Enumerating the DOM subtree captures children
    // even when state relationships have already been rewritten by a command.
    rootEl.querySelectorAll('.wc-component[data-id]').forEach((node) => {
      const did = node.getAttribute('data-id');
      if (did) subtreeIds.add(did);
    });
  }

  // Remove the container root; this removes the whole subtree from the DOM.
  if (rootEl) {
    rootEl.remove();
  }

  // Invalidate every cache entry of the subtree. Any cached root that is still
  // connected outside the removed root (should be rare) is detached too.
  subtreeIds.forEach((sid) => {
    const cached = elementCache.get(sid);
    if (cached && cached !== rootEl && cached.isConnected) {
      cached.remove();
    }
    elementCache.delete(sid);
  });
  elementCache.delete(id);

  return Array.from(subtreeIds);
}

/**
 * Patches a single object's DOM element when its state changes.
 */
export function patchObject(id) {
  const obj = getObjectById(id);
  if (!obj) {
    unmountObject(id);
    return;
  }

  let el = getElementByObjectId(id);
  if (!el) {
    // Not mounted (culled, or a nested child whose container is offscreen).
    // The culling run / container remount builds it from current state.
    return;
  }

  const config = getComponentConfig(obj.type);
  if (!config) return;

  // Apply visual settings
  const pageObjects = getObjects();
  const parentObj = obj.parentId ? pageObjects.find(o => o.id === obj.parentId) : null;
  applyCommonStyles(obj, el, parentObj);

  // Call component-specific patch functions
  config.editableProperties.forEach(prop => {
    if (prop === 'constraints') {
      config.onPropertyChange(obj, 'constraints', obj.constraints, el);
    } else if (prop === 'metadata') {
      config.onPropertyChange(obj, 'metadata', obj.metadata, el);
    } else if (obj[prop] !== undefined) {
      config.onPropertyChange(obj, prop, obj[prop], el);
    }
  });

  // Re-patch z-order and locking classes if necessary
  el.style.zIndex = obj.zIndex;
  el.classList.toggle('locked', !!obj.locked);
  el.classList.toggle('hidden-object', !!obj.hidden);
}

/**
 * Executes a viewport culling pass on top-level canvas objects.
 *
 * Visible, non-hidden top-level objects are mounted (with their full child
 * subtree); offscreen or hidden top-level objects are cascade-unmounted
 * (subtree DOM + cache). Visibility is evaluated for top-level objects only:
 * container children move with their parent and never cull independently.
 */
export function executeViewportCulling() {
  const viewport = document.getElementById('canvas-scroll-container');
  if (!viewport) return;

  const view = state.view;
  const zoom = view.zoom;
  const panX = view.panX;
  const panY = view.panY;

  const vWidth = viewport.clientWidth;
  const vHeight = viewport.clientHeight;

  // Compute viewport bounds in canvas coordinates.
  // Since we are panning manually via translates, the visible canvas rect is
  // the inverse of the workspace transform; a 200px buffer avoids churn at edges.
  const xMin = -panX / zoom - 200;
  const xMax = (-panX + vWidth) / zoom + 200;
  const yMin = -panY / zoom - 200;
  const yMax = (-panY + vHeight) / zoom + 200;

  const pageObjects = getObjects();

  // Filter top-level elements (no parent group). Nested objects are managed
  // by their container's mount/unmount cascade.
  const topLevelObjects = pageObjects.filter(obj => !obj.parentId);

  topLevelObjects.forEach(obj => {
    // Get axis-aligned bounds of object (including rotation)
    const bounds = getRotatedBounds(obj.x, obj.y, obj.width, obj.height, obj.rotation);

    // Check intersection with viewport (buffered rect)
    const isVisible = !(
      bounds.right < xMin ||
      bounds.left > xMax ||
      bounds.bottom < yMin ||
      bounds.top > yMax
    );

    const shouldBeMounted = isVisible && !obj.hidden;

    // Resolve the LIVE root (the getter validates cache connectivity and
    // falls back to a canvas-layer DOM lookup).
    const el = getElementByObjectId(obj.id);

    if (shouldBeMounted) {
      if (!el) {
        // Not mounted or only stale cache -> build the complete subtree from
        // the current state (mountObject discards any leftover same-id node).
        mountObject(obj, pageObjects);
      } else if (!el.isConnected) {
        // Defensive reconciliation: re-attach a detached root.
        const mainContainer = getCanvasLayer();
        if (mainContainer) mainContainer.appendChild(el);
      }
    } else if (el || elementCache.has(obj.id)) {
      // Offscreen or hidden: cascade-unmount the container and its subtree.
      unmountObject(obj.id);
    }
  });
}

/**
 * Targeted UI render dispatcher.
 * Handles state updates without re-building the entire DOM.
 */
export function initRenderCoordinator() {
  // Listen to state changes
  state.subscribe((event, detail) => {
    switch (event) {
      case 'project-loaded':
      case 'page-changed':
        clearCanvasDOM();
        executeViewportCulling();
        break;
      case 'objects-changed': {
        const { changeType, objectIds } = detail;
        if (changeType === 'refresh') {
          clearCanvasDOM();
          executeViewportCulling();
        } else if (changeType === 'add') {
          executeViewportCulling();
        } else if (changeType === 'delete') {
          // unmountObject cascades to the full subtree (DOM + cache), so
          // deleting a selected group invalidates parent and child entries
          // even though objectIds only carries the parent id.
          if (objectIds) {
            objectIds.forEach(id => unmountObject(id));
          }
          executeViewportCulling();
        } else if (changeType === 'modify') {
          if (objectIds) {
            objectIds.forEach(id => {
              const obj = getObjectById(id);
              if (obj && obj.parentId) {
                // If it is nested inside a group, patch it in place. A missing
                // element means the subtree is currently culled; the next
                // container remount rebuilds it from current state.
                patchObject(id);
              } else {
                // Top level objects - patch or cull-evaluate (e.g. hide/show,
                // geometry crossing the viewport edge).
                executeViewportCulling();
                patchObject(id);
              }
            });
          }
        }
        break;
      }
      case 'view-changed':
        executeViewportCulling();
        break;
    }
  });
}

// ---------------------------------------------------------------------------
// Verification / inspection surface
//
// These helpers let the local browser verification (tests/) and external
// acceptance harnesses assert cache invariants without reaching into module
// privates. The same surface is mirrored on window.__WCC_RENDER__ so scripts
// driving the real index.html via page.evaluate can inspect the cache too.
// ---------------------------------------------------------------------------

/**
 * Returns a snapshot of all cached object ids.
 */
export function getElementCacheIds() {
  return Array.from(elementCache.keys());
}

/**
 * Whether an object id currently has a cache entry.
 */
export function isObjectCached(id) {
  return elementCache.has(id);
}

/**
 * Audits the cache/DOM invariants of the mounted canvas tree:
 *  - every cached root is connected, has the matching data-id and lives in
 *    the canvas objects layer;
 *  - every `.wc-component[data-id]` in the layer is cached exactly once and
 *    maps to the same node;
 *  - no object id appears more than once in the layer.
 */
export function getRenderCacheAudit() {
  const layer = getCanvasLayer();
  const problems = [];

  for (const [id, el] of elementCache.entries()) {
    if (!el || typeof el.isConnected !== 'boolean' || !el.isConnected) {
      problems.push(`cache:${id}:detached-or-missing`);
      continue;
    }
    if (el.getAttribute('data-id') !== id) {
      problems.push(`cache:${id}:data-id-mismatch`);
    }
    if (layer && !layer.contains(el)) {
      problems.push(`cache:${id}:outside-canvas-layer`);
    }
  }

  let domComponentCount = 0;
  if (layer) {
    const nodes = layer.querySelectorAll('.wc-component[data-id]');
    domComponentCount = nodes.length;
    const seen = new Map();
    nodes.forEach((node) => {
      const id = node.getAttribute('data-id');
      seen.set(id, (seen.get(id) || 0) + 1);
      if (!elementCache.has(id)) {
        problems.push(`dom:${id}:not-in-cache`);
      } else if (elementCache.get(id) !== node) {
        problems.push(`dom:${id}:cache-points-to-different-node`);
      }
    });
    for (const [id, count] of seen.entries()) {
      if (count > 1) problems.push(`dom:${id}:duplicate-count-${count}`);
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    cacheSize: elementCache.size,
    domComponentCount
  };
}

if (typeof window !== 'undefined') {
  window.__WCC_RENDER__ = Object.freeze({
    getCacheIds: getElementCacheIds,
    isCached: isObjectCached,
    getAudit: getRenderCacheAudit,
    collectSubtreeIds,
    getElementByObjectId,
    mountObject,
    unmountObject,
    clearCanvasDOM,
    executeViewportCulling
  });
}
