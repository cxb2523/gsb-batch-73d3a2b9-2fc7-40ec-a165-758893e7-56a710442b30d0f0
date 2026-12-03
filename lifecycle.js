// lifecycle.js — one explicit version + resource lifetime shared by every
// asynchronous path in Light Studio:
//
//   * image upload / image switch        -> bumpRevision() invalidates old work
//   * asynchronous depth estimation       -> deliverDepth() is version-checked
//   * undo / redo (history restore)       -> bumpRevision() + resource sweep
//   * tiled PNG export                   -> beginExport()/endExport() gate
//
// The module intentionally knows nothing about the DOM, WebGL or the depth
// model. The browser app injects the side effects (gl.deleteTexture,
// URL.revokeObjectURL, applying a depth result). That makes every race rule
// executable under `node --test` with plain fakes and no model or GPU.

// Monotonic generation counter. Every image load and every history restore
// opens a new revision; asynchronous results carry the revision they started
// with and are only accepted while it is still current.
export class VersionGate {
  #revision = 0;

  get revision() {
    return this.#revision;
  }

  // Open a new generation. Returns the new revision number.
  bump() {
    return ++this.#revision;
  }

  isCurrent(revision) {
    return Number.isInteger(revision) && revision > 0 && revision === this.#revision;
  }
}

// Tracks disposable handles (WebGL textures, object URLs, canvases) together
// with the revision that owned them. Release is idempotent: a handle that was
// already deleted/revoked is never disposed twice, and each handle keeps its
// own disposer so a URL can never be routed to gl.deleteTexture.
export class ResourceLedger {
  #records = new Map(); // handle -> record (kept after release for idempotency)
  #byRevision = new Map(); // revision -> Set<handle> of LIVE handles
  #defaultRelease;

  constructor({ release = null } = {}) {
    this.#defaultRelease = typeof release === 'function' ? release : null;
  }

  // Register a handle. `release` overrides the ledger default for this item.
  track(handle, { revision = 0, kind = 'resource', release = null } = {}) {
    if (handle === null || handle === undefined) return handle;
    this.#records.set(handle, {
      kind,
      revision,
      released: false,
      release: typeof release === 'function' ? release : this.#defaultRelease,
    });
    let set = this.#byRevision.get(revision);
    if (!set) {
      set = new Set();
      this.#byRevision.set(revision, set);
    }
    set.add(handle);
    return handle;
  }

  // Dispose one handle exactly once. Returns true if the handle was known
  // (including an already-released record); false for an unknown handle, which
  // the caller may dispose through its own legacy path.
  release(handle) {
    const record = this.#records.get(handle);
    if (!record) return false;
    if (record.released) return true;
    record.released = true;
    const set = this.#byRevision.get(record.revision);
    if (set) {
      set.delete(handle);
      if (set.size === 0) this.#byRevision.delete(record.revision);
    }
    record.release?.(handle);
    return true;
  }

  // Dispose every live tracked handle owned by one revision. Used as a safety
  // net when a generation is replaced (the normal texture swap already
  // releases the three singleton textures, but this covers missed handles).
  releaseRevision(revision) {
    const set = this.#byRevision.get(revision);
    if (!set) return 0;
    const handles = [...set];
    let count = 0;
    for (const handle of handles) if (this.release(handle)) count++;
    return count;
  }

  releaseAll() {
    let count = 0;
    for (const revision of [...this.#byRevision.keys()]) count += this.releaseRevision(revision);
    return count;
  }

  // Number of currently live (not yet released) tracked handles.
  get size() {
    let count = 0;
    for (const record of this.#records.values()) if (!record.released) count++;
    return count;
  }

  has(handle) {
    const record = this.#records.get(handle);
    return Boolean(record && !record.released);
  }
}

// Coordinates the whole studio session. One instance is owned by app.js.
export class StudioLifecycle {
  #versions = new VersionGate();
  #resources;
  #disposeTexture;
  #revokeURL;
  #exportToken = null;
  #exportSeq = 0;
  #pendingDepth = null; // {revision, payload, apply}

  constructor({ disposeTexture = null, revokeURL = null } = {}) {
    this.#disposeTexture = typeof disposeTexture === 'function' ? disposeTexture : () => {};
    this.#revokeURL = typeof revokeURL === 'function' ? revokeURL : () => {};
    this.#resources = new ResourceLedger();
  }

  // --- versions -----------------------------------------------------------
  get revision() {
    return this.#versions.revision;
  }

  bumpRevision() {
    return this.#versions.bump();
  }

  isCurrent(revision) {
    return this.#versions.isCurrent(revision);
  }

  // --- resources ----------------------------------------------------------
  trackTexture(texture, revision = this.revision) {
    return this.#resources.track(texture, {
      revision,
      kind: 'texture',
      release: t => this.#disposeTexture(t),
    });
  }

  releaseTexture(texture) {
    if (texture === null || texture === undefined) return false;
    // Tracked textures carry their own gl.deleteTexture disposer and release
    // exactly once. An untracked handle (e.g. created before the ledger) still
    // gets the legacy direct deletion.
    if (!this.#resources.release(texture)) this.#disposeTexture(texture);
    return true;
  }

  trackObjectURL(url, revision = this.revision) {
    return this.#resources.track(url, {
      revision,
      kind: 'object-url',
      release: u => this.#revokeURL(u),
    });
  }

  revokeObjectURL(url) {
    if (url === null || url === undefined) return false;
    if (!this.#resources.release(url)) this.#revokeURL(url);
    return true;
  }

  releaseRevisionResources(revision) {
    return this.#resources.releaseRevision(revision);
  }

  get trackedResourceCount() {
    return this.#resources.size;
  }

  // --- export gate --------------------------------------------------------
  get exporting() {
    return this.#exportToken !== null;
  }

  // Begin a tiled export. The returned opaque token must be passed to
  // endExport(); nested exports are rejected by the app's own click guard.
  beginExport() {
    const token = { id: ++this.#exportSeq };
    this.#exportToken = token;
    return token;
  }

  // Close the export epoch. A depth result that arrived while the export was
  // running is flushed now — but only if its revision is still current. The
  // canvas has already been restored by the caller's export wrapper, so the
  // flushed texture is picked up by the next render frame.
  endExport(token = null) {
    if (token && this.#exportToken && token.id !== this.#exportToken.id) {
      return { ended: false, flushed: null };
    }
    this.#exportToken = null;
    const pending = this.#pendingDepth;
    this.#pendingDepth = null;
    if (!pending) return { ended: true, flushed: null };
    if (this.#versions.isCurrent(pending.revision)) {
      pending.apply(pending.payload, pending.revision);
      return { ended: true, flushed: 'applied' };
    }
    // The image (or history position) moved on during the export: the parked
    // result belongs to an old generation and is discarded without touching the
    // current renderer.
    return { ended: true, flushed: 'stale' };
  }

  // Drop a parked depth result without applying it (used by teardown/tests).
  discardPendingDepth() {
    const pending = this.#pendingDepth;
    this.#pendingDepth = null;
    return pending ? { revision: pending.revision, payload: pending.payload } : null;
  }

  get pendingDepth() {
    return this.#pendingDepth ? { revision: this.#pendingDepth.revision } : null;
  }

  // --- asynchronous depth delivery --------------------------------------
  //
  // Deliver a finished depth estimation tagged with the revision that started
  // it. `apply(payload)` performs the browser-side texture install and state
  // update; it is only ever invoked for a current revision and never while an
  // export owns the preview canvas.
  //
  // Returns:
  //   { outcome: 'applied'  }  apply() ran synchronously
  //   { outcome: 'deferred' }  parked until endExport() (newest wins)
  //   { outcome: 'stale'    }  belongs to a superseded generation; dropped
  deliverDepth(revision, payload, apply) {
    if (!this.#versions.isCurrent(revision)) {
      return { outcome: 'stale', revision };
    }
    if (this.#exportToken) {
      // Coalesce to the newest result: depth estimation is serialized by the
      // app, but a queued follow-up can also finish inside one export window.
      this.#pendingDepth = { revision, payload, apply: typeof apply === 'function' ? apply : () => {} };
      return { outcome: 'deferred', revision };
    }
    if (typeof apply === 'function') apply(payload, revision);
    return { outcome: 'applied', revision };
  }
}
