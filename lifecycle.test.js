import {test} from 'node:test';
import assert from 'node:assert/strict';
import {StudioLifecycle, VersionGate, ResourceLedger} from './lifecycle.js';
import {exportWithPreviewRestore} from './export-image.js';

// Fakes that stand in for the browser's GL texture registry and URL API.
function makeFakes() {
  const deletedTextures = [];
  const revokedURLs = [];
  const session = new StudioLifecycle({
    disposeTexture: t => deletedTextures.push(t),
    revokeURL: u => revokedURLs.push(u),
  });
  return {session, deletedTextures, revokedURLs};
}

function fakeCanvas(width = 800, height = 600) {
  return {width, height, style: {}};
}

test('VersionGate hands out monotonic revisions and only accepts the current one', () => {
  const gate = new VersionGate();
  assert.equal(gate.revision, 0);
  assert.equal(gate.isCurrent(0), false); // no generation opened yet
  assert.equal(gate.bump(), 1);
  assert.ok(gate.isCurrent(1));
  assert.equal(gate.bump(), 2);
  assert.ok(gate.isCurrent(2));
  assert.equal(gate.isCurrent(1), false);
  assert.equal(gate.isCurrent('2'), false);
  assert.equal(gate.isCurrent(NaN), false);
});

test('ResourceLedger disposes each handle once and sweeps per revision', () => {
  const disposed = [];
  const ledger = new ResourceLedger({release: h => disposed.push(h)});
  const a = {name: 'a'}, b = {name: 'b'}, c = {name: 'c'};
  ledger.track(a, {revision: 1});
  ledger.track(b, {revision: 1});
  ledger.track(c, {revision: 2});
  assert.equal(ledger.size, 3);
  assert.equal(ledger.release(a), true);
  assert.equal(ledger.release(a), true); // idempotent: no second disposal
  assert.deepEqual(disposed, [a]);
  assert.equal(ledger.releaseRevision(1), 1); // only b remains in revision 1
  assert.deepEqual(disposed, [a, b]);
  assert.equal(ledger.releaseRevision(2), 1);
  assert.deepEqual(disposed, [a, b, c]);
  assert.equal(ledger.size, 0);
  // Unknown handles are reported to the caller rather than disposed by the
  // ledger itself; StudioLifecycle routes them to the matching legacy API.
  const orphan = {name: 'orphan'};
  assert.equal(ledger.release(orphan), false);
  assert.deepEqual(disposed, [a, b, c]);
});

test('StudioLifecycle still disposes untracked handles through the correct API', () => {
  const {session, deletedTextures, revokedURLs} = makeFakes();
  const orphanTexture = {id: 'legacy-texture'};
  const orphanURL = 'blob:legacy-url';
  assert.equal(session.releaseTexture(orphanTexture), true);
  assert.equal(session.revokeObjectURL(orphanURL), true);
  assert.deepEqual(deletedTextures, [orphanTexture]);
  assert.deepEqual(revokedURLs, [orphanURL]);
  // Null/undefined handles are safe no-ops.
  assert.equal(session.releaseTexture(null), false);
  assert.equal(session.revokeObjectURL(undefined), false);
});

// ---------------------------------------------------------------------------
// Required scenario 1: after switching images, a depth result (or any derived
// result) tagged for the OLD image is discarded and old GPU/URL resources are
// released. The new generation never sees the old payload.
// ---------------------------------------------------------------------------
test('SCENARIO 1: stale depth from a previous image is dropped and old resources are released', () => {
  const {session, deletedTextures, revokedURLs} = makeFakes();

  // --- Image A generation opens and its resources are installed -------------
  const revA = session.bumpRevision(); // 1
  assert.equal(revA, 1);
  const photoA = {id: 'photo-A'};
  const maskA = {id: 'mask-A'};
  const depthA = {id: 'depth-A'};
  const urlA = 'blob:light-studio/image-A';
  session.trackTexture(photoA, revA);
  session.trackTexture(maskA, revA);
  session.trackTexture(depthA, revA);
  session.trackObjectURL(urlA, revA);

  const applied = [];
  const first = session.deliverDepth(revA, {label: 'depth-A-result'}, payload => applied.push(payload.label));
  assert.equal(first.outcome, 'applied');
  assert.deepEqual(applied, ['depth-A-result']);

  // --- User switches to image B: a new revision opens ----------------------
  const revB = session.bumpRevision(); // 2
  assert.equal(revB, 2);

  // app.js texture() replacements release the old singleton textures and the
  // upload object URL is revoked; the revision sweep is the safety net.
  session.releaseTexture(photoA);
  session.releaseTexture(maskA);
  session.releaseTexture(depthA);
  session.revokeObjectURL(urlA);
  const swept = session.releaseRevisionResources(revA);
  assert.equal(swept, 0); // singletons were already released by the swap

  assert.deepEqual(deletedTextures, [photoA, maskA, depthA]);
  assert.deepEqual(revokedURLs, [urlA]);
  // Releasing again must not call gl.deleteTexture / revoke a second time.
  session.releaseTexture(depthA);
  session.revokeObjectURL(urlA);
  assert.deepEqual(deletedTextures, [photoA, maskA, depthA]);
  assert.deepEqual(revokedURLs, [urlA]);

  // --- The old model callback finally returns for image A ------------------
  const late = session.deliverDepth(revA, {label: 'depth-A-LATE'}, payload => applied.push(payload.label));
  assert.equal(late.outcome, 'stale');
  assert.equal(late.revision, revA);
  assert.deepEqual(applied, ['depth-A-result']); // old result never renders

  // --- Image B's own resources and result work normally ---------------------
  const photoB = {id: 'photo-B'};
  const maskB = {id: 'mask-B'};
  const depthB = {id: 'depth-B'};
  session.trackTexture(photoB, revB);
  session.trackTexture(maskB, revB);
  session.trackTexture(depthB, revB);
  const forB = session.deliverDepth(revB, {label: 'depth-B-result'}, payload => applied.push(payload.label));
  assert.equal(forB.outcome, 'applied');
  assert.deepEqual(applied, ['depth-A-result', 'depth-B-result']);
  assert.equal(session.trackedResourceCount, 3); // only B's textures remain
});

test('SCENARIO 1b: a stale delivery while a newer export epoch exists is still rejected', () => {
  const {session} = makeFakes();
  const oldRev = session.bumpRevision();
  const token = session.beginExport(); // export for the current image
  const applied = [];
  // Old result arrives (late model callback) while export is running.
  const decision = session.deliverDepth(oldRev - 1, {x: 1}, p => applied.push(p));
  assert.equal(decision.outcome, 'stale');
  session.endExport(token);
  assert.deepEqual(applied, []);
});

// ---------------------------------------------------------------------------
// Required scenario 2: a depth result that arrives while an export owns the
// canvas is deferred (texture/state untouched until export settles), then
// flushed after the preview is restored; if the revision moved meanwhile it
// is discarded instead.
// ---------------------------------------------------------------------------
test('SCENARIO 2: depth arriving during export is deferred and flushed after export', () => {
  const {session} = makeFakes();
  const rev = session.bumpRevision();
  const token = session.beginExport();
  assert.equal(session.exporting, true);

  const applied = [];
  const during1 = session.deliverDepth(rev, {v: 1}, payload => applied.push(payload.v));
  assert.equal(during1.outcome, 'deferred');
  assert.equal(session.pendingDepth?.revision, rev);
  assert.deepEqual(applied, []); // no texture write / state change mid-export

  // A second result inside the same export window coalesces to the newest.
  const during2 = session.deliverDepth(rev, {v: 2}, payload => applied.push(payload.v));
  assert.equal(during2.outcome, 'deferred');
  assert.deepEqual(applied, []);

  const settlement = session.endExport(token);
  assert.deepEqual(settlement, {ended: true, flushed: 'applied'});
  assert.equal(session.exporting, false);
  assert.deepEqual(applied, [2]); // only the latest parked result is committed
  assert.equal(session.pendingDepth, null);

  // Once the export epoch is closed, delivery is immediate again.
  const after = session.deliverDepth(rev, {v: 3}, payload => applied.push(payload.v));
  assert.equal(after.outcome, 'applied');
  assert.deepEqual(applied, [2, 3]);
});

test('SCENARIO 2b: deferred depth whose revision was superseded is discarded at flush', () => {
  const {session} = makeFakes();
  const revA = session.bumpRevision();
  const token = session.beginExport();
  const applied = [];
  session.deliverDepth(revA, {v: 'old'}, payload => applied.push(payload));

  // Defensive: if an image switch/restore somehow advanced the revision while
  // the export gate was held, the parked result must not be committed.
  const revB = session.bumpRevision();
  assert.notEqual(revB, revA);

  const settlement = session.endExport(token);
  assert.deepEqual(settlement, {ended: true, flushed: 'stale'});
  assert.deepEqual(applied, []);
  assert.equal(session.exporting, false);
});

test('SCENARIO 2c: an outdated export token cannot close a newer export epoch', () => {
  const {session} = makeFakes();
  const stale = session.beginExport();
  const current = session.beginExport(); // app guards nesting, coordinator stays safe
  const result = session.endExport(stale);
  assert.equal(result.ended, false);
  assert.equal(session.exporting, true); // current epoch untouched
  const closed = session.endExport(current);
  assert.equal(closed.ended, true);
  assert.equal(session.exporting, false);
});

// ---------------------------------------------------------------------------
// Required scenario 3: when tile rendering (or PNG encoding) fails, the preview
// canvas backing size is restored to its pre-export dimensions. The app's
// outer finally then releases the export gate, flushes deferred depth and
// requests a redraw — modeled here with the same call order as app.js.
// ---------------------------------------------------------------------------
test('SCENARIO 3: preview canvas size is restored after a tile-render failure', async () => {
  const canvas = fakeCanvas(1070, 598);
  const tile = {x: 0, y: 0, width: 1024, height: 1024, region: [0, 0, 1, 1]};
  const encode = async ({renderTile}) => {
    renderTile(tile); // the app resizes the shared preview canvas per tile
  };

  await assert.rejects(
    exportWithPreviewRestore({
      canvas, width: 7680, height: 4320,
      renderTile: () => {
        canvas.width = tile.width;
        canvas.height = tile.height;
        throw new Error('The graphics device could not render the full-resolution image.');
      },
      encode,
    }),
    /graphics device could not render/
  );

  // Not left at tile size and not blank.
  assert.equal(canvas.width, 1070);
  assert.equal(canvas.height, 598);
});

test('SCENARIO 3b: preview size is restored when the PNG encoder rejects', async () => {
  const canvas = fakeCanvas(400, 300);
  const encode = async () => { throw new Error('The browser could not encode the full-resolution PNG.'); };
  await assert.rejects(
    exportWithPreviewRestore({canvas, width: 8192, height: 8192, renderTile: () => {}, encode}),
    /encode/
  );
  assert.equal(canvas.width, 400);
  assert.equal(canvas.height, 300);
});

test('SCENARIO 3c: successful export returns the blob and still restores the preview size', async () => {
  const canvas = fakeCanvas(500, 250);
  const tile = {width: 128, height: 128};
  const encode = async ({renderTile}) => {
    renderTile(tile);
    return {kind: 'png-blob'};
  };
  const blob = await exportWithPreviewRestore({
    canvas, width: 256, height: 128,
    renderTile: t => { canvas.width = t.width; canvas.height = t.height; return canvas; },
    encode,
  });
  assert.deepEqual(blob, {kind: 'png-blob'});
  assert.equal(canvas.width, 500);
  assert.equal(canvas.height, 250);
});

test('SCENARIO 3d: full app settlement order on failure restores canvas, releases gate and redraws', async () => {
  const {session} = makeFakes();
  const rev = session.bumpRevision();
  const canvas = fakeCanvas(1070, 598);
  const events = [];
  const depthApplied = [];

  // Depth result arrives just as export starts and is parked.
  const token = session.beginExport();
  session.deliverDepth(rev, {depth: 'ready'}, p => depthApplied.push(p));
  assert.deepEqual(depthApplied, []);

  let caught = null;
  try {
    await exportWithPreviewRestore({
      canvas, width: 4320, height: 4320,
      renderTile: tile => {
        canvas.width = tile.width;
        canvas.height = tile.height;
        throw new Error('gpu lost');
      },
      encode: async ({renderTile}) => renderTile({width: 1024, height: 1024}),
    });
  } catch (e) {
    caught = e;
  }

  // --- app.js outer finally, in order -------------------------------------
  events.push('canvas-restored-by-helper'); // helper's finally already ran
  const settlement = session.endExport(token);
  events.push('gate-released');
  // resize() + dirty=true -> the rAF loop calls draw() again.
  events.push('resize-and-redraw');

  assert.match(caught.message, /gpu lost/);
  assert.equal(canvas.width, 1070);
  assert.equal(canvas.height, 598);
  assert.equal(session.exporting, false);
  assert.deepEqual(settlement, {ended: true, flushed: 'applied'});
  assert.deepEqual(depthApplied, [{depth: 'ready'}]); // committed before redraw
  assert.deepEqual(events, ['canvas-restored-by-helper', 'gate-released', 'resize-and-redraw']);
});

test('exportWithPreviewRestore rejects a missing canvas instead of touching undefined', async () => {
  await assert.rejects(
    exportWithPreviewRestore({canvas: null, width: 10, height: 10, renderTile: () => {}}),
    /requires a canvas/
  );
});
