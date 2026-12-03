/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileTsToDataUrl } from './helpers/ts-loader.mjs';
import { installMockDom, paintRect, pixelAt } from './helpers/mock-dom.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const W = 40;
const H = 40;
const RED = '#ff0000';
const BLUE = '#0066ff';

describe('Floating selection consistency across tools, layers, history and export', () => {
  let CanvasEngine;
  let SelectionTool;
  let getSelectionCompositeCanvas;
  let dom;

  before(async () => {
    dom = installMockDom(W, H);

    const engineUrl = transpileTsToDataUrl(
      path.resolve(__dirname, '../src/engine/CanvasEngine.ts')
    );
    const engineMod = await import(engineUrl);
    CanvasEngine = engineMod.CanvasEngine;

    const selectUrl = transpileTsToDataUrl(
      path.resolve(__dirname, '../src/engine/tools/SelectionTool.ts')
    );
    const selectMod = await import(selectUrl);
    SelectionTool = selectMod.SelectionTool;

    const imageIOUrl = transpileTsToDataUrl(
      path.resolve(__dirname, '../src/utils/imageIO.ts')
    );
    const imageIOMod = await import(imageIOUrl);
    getSelectionCompositeCanvas = imageIOMod.getSelectionCompositeCanvas;

    assert.equal(typeof CanvasEngine, 'function');
    assert.equal(typeof SelectionTool, 'function');
    assert.equal(typeof getSelectionCompositeCanvas, 'function');
  });

  after(() => {
    dom.restore();
  });

  let engine;
  let selectTool;
  let activeLayer;
  let selectionEvents;

  beforeEach(() => {
    const container = dom.document.createElement('div');
    engine = new CanvasEngine(container, W, H);
    engine.setTool('select');
    selectTool = engine.activeTool;
    assert.ok(selectTool instanceof SelectionTool);

    activeLayer = engine.getActiveLayer();
    // A solid red block on the writable layer is what the marquee will lift.
    paintRect(activeLayer.canvas, 4, 4, 8, 8, RED);
    engine.render();
    engine.commitHistory();

    selectionEvents = [];
    engine.addSelectionChangeListener((rect) => selectionEvents.push(rect));
  });

  /** Drive a marquee drag from (x0,y0) to (x1,y1), then grab inside and move it. */
  function liftAndMove(marquee, grab, release) {
    selectTool.onPointerDown(engine, { x: marquee.x0, y: marquee.y0 });
    selectTool.onPointerMove(engine, { x: marquee.x1, y: marquee.y1 });
    selectTool.onPointerUp(engine, { x: marquee.x1, y: marquee.y1 });
    assert.ok(selectTool.selection, 'marquee selection must be established');
    assert.equal(selectTool.hasFloatingContent(), false, 'marquee alone has no floating pixels');

    selectTool.onPointerDown(engine, { x: grab.x, y: grab.y });
    assert.equal(selectTool.hasFloatingContent(), true, 'grabbing the marquee must lift pixels');
    selectTool.onPointerMove(engine, { x: release.x, y: release.y });
    selectTool.onPointerUp(engine, { x: release.x, y: release.y });
  }

  /** Read a pixel from the CURRENT active layer (history navigation swaps layer objects). */
  function activePixel(x, y) {
    return pixelAt(engine.getActiveLayer().canvas, x, y);
  }

  function overlayIsEmpty() {
    return engine.overlayCanvas._getPixels().every((v) => v === 0);
  }

  test('normal path: tool switch and layer switch commit floating pixels with one history entry', () => {
    const historyBefore = engine.history.currentIndex;

    // Marquee (4,4)-(12,12), grab at (6,6), drag to (16,10) -> selection at (14,8).
    liftAndMove({ x0: 4, y0: 4, x1: 12, y1: 12 }, { x: 6, y: 6 }, { x: 16, y: 10 });

    const movedRect = selectTool.selection;
    assert.deepEqual(movedRect, { x: 14, y: 8, width: 8, height: 8 });

    // While floating, the source hole is transparent and the red lives on the overlay only.
    assert.deepEqual(activePixel(5, 5), [0, 0, 0, 0], 'source pixels must be lifted (hole)');
    assert.equal(engine.history.currentIndex, historyBefore, 'lifting/moving must not push history');

    // Switching tools commits the floating content exactly once.
    engine.setTool('brush');
    assert.equal(selectTool.hasFloatingContent(), false, 'floating content must be cleared after commit');
    assert.equal(selectTool.selection, null, 'marquee must be cleared after tool switch');
    assert.equal(engine.history.currentIndex, historyBefore + 1, 'tool switch must add exactly one history entry');

    // The red pixels now exist in the layer at the moved location.
    assert.deepEqual(activePixel(15, 9), [255, 0, 0, 255], 'moved pixels must be committed to layer');
    assert.deepEqual(activePixel(5, 5), [0, 0, 0, 0], 'original source location stays cleared');

    // Overlay must be empty after commit (no duplicate rendering).
    assert.ok(overlayIsEmpty(), 'overlay must contain no residual floating pixels');

    // The tool-switch commit announces that the selection has been cleared.
    assert.ok(
      selectionEvents.some((r) => r === null),
      'a selection-cleared notification must fire on tool-switch commit'
    );

    // Layer-switch path: fresh floating move, then click another layer.
    engine.setTool('select');
    const layerCanvas = engine.getActiveLayer().canvas;
    paintRect(layerCanvas, 20, 20, 4, 4, BLUE);
    engine.render();
    engine.commitHistory();
    const historyBeforeSwitch = engine.history.currentIndex;

    liftAndMove({ x0: 20, y0: 20, x1: 24, y1: 24 }, { x: 21, y: 21 }, { x: 30, y: 30 });
    const bgIndex = engine.layers.findIndex((l) => l.name === 'Background');
    assert.notEqual(bgIndex, engine.activeLayerIndex);

    engine.setActiveLayerIndex(bgIndex);
    assert.equal(selectTool.hasFloatingContent(), false, 'layer switch must resolve floating content');
    assert.equal(engine.history.currentIndex, historyBeforeSwitch + 1, 'layer switch must add exactly one history entry');
    assert.equal(engine.activeLayerIndex, bgIndex);
    assert.deepEqual(pixelAt(layerCanvas, 31, 31), [0, 102, 255, 255], 'blue pixels committed before layer change');
  });

  test('undo/redo: overlay never keeps stale floating pixels and redo restores committed pixels', () => {
    const layerCanvas = activeLayer.canvas;
    // Add a second edit so undo has somewhere to go while keeping the red block.
    paintRect(layerCanvas, 30, 30, 4, 4, BLUE);
    engine.render();
    engine.commitHistory();
    const initialHistory = engine.history.currentIndex;
    assert.ok(initialHistory >= 2, 'test fixture needs at least two history states');

    liftAndMove({ x0: 4, y0: 4, x1: 12, y1: 12 }, { x: 6, y: 6 }, { x: 16, y: 10 });
    assert.equal(selectTool.hasFloatingContent(), true);

    // Undo while floating: must NOT commit, must NOT corrupt the redo branch.
    engine.undo();
    assert.equal(selectTool.hasFloatingContent(), false, 'undo must clear floating content without committing');
    assert.equal(selectTool.selection, null, 'undo must clear the marquee');
    assert.ok(overlayIsEmpty(), 'overlay must not retain stale floating pixels after undo');
    // The restored snapshot predates the lift, so the red block is back at its origin.
    assert.deepEqual(activePixel(5, 5), [255, 0, 0, 255], 'undo restores original pixels');
    assert.deepEqual(activePixel(15, 9), [0, 0, 0, 0], 'moved location empty after undo');
    assert.equal(engine.history.currentIndex, initialHistory - 1, 'undo must actually navigate history');
    assert.equal(engine.history.canRedo(), true, 'redo branch must survive an undo performed while floating');

    // Redo restores the snapshot taken before the move (the lift itself never made history).
    engine.redo();
    assert.equal(selectTool.hasFloatingContent(), false);
    assert.equal(selectTool.selection, null);
    assert.ok(overlayIsEmpty(), 'overlay stays clean after redo');
    assert.deepEqual(activePixel(5, 5), [255, 0, 0, 255], 'redo restores the pre-move pixels');
    assert.deepEqual(activePixel(31, 31), [0, 102, 255, 255], 'redo restores the second edit');

    // Now the committed-move path: lift, move, commit via tool switch, then undo/redo the commit.
    engine.setTool('select');
    liftAndMove({ x0: 4, y0: 4, x1: 12, y1: 12 }, { x: 6, y: 6 }, { x: 16, y: 10 });
    engine.setTool('brush');
    const committedIndex = engine.history.currentIndex;
    assert.deepEqual(activePixel(15, 9), [255, 0, 0, 255], 'commit placed red at new location');

    engine.undo();
    assert.deepEqual(activePixel(15, 9), [0, 0, 0, 0], 'undo removes committed move');
    assert.deepEqual(activePixel(5, 5), [255, 0, 0, 255], 'undo restores source pixels');
    assert.ok(overlayIsEmpty(), 'no overlay residue after undoing a committed move');

    engine.redo();
    assert.equal(engine.history.currentIndex, committedIndex, 'redo returns to the committed snapshot');
    assert.deepEqual(activePixel(15, 9), [255, 0, 0, 255], 'redo restores committed pixels');
    assert.deepEqual(activePixel(5, 5), [0, 0, 0, 0], 'source stays cleared after redo');
  });

  test('locked layer: floating content is safely discarded, never written, and selection change is notified', () => {
    const activeIndex = engine.activeLayerIndex;

    liftAndMove({ x0: 4, y0: 4, x1: 12, y1: 12 }, { x: 6, y: 6 }, { x: 16, y: 10 });
    assert.equal(selectTool.hasFloatingContent(), true);
    const historyBeforeLock = engine.history.currentIndex;

    // Locking the active layer while floating must discard, not write.
    engine.setLayerLocked(activeIndex, true);
    assert.equal(activeLayer.locked, true);
    assert.equal(selectTool.hasFloatingContent(), false, 'floating content must be discarded on lock');
    assert.equal(selectTool.selection, null, 'marquee must be cleared on lock discard');
    assert.deepEqual(pixelAt(activeLayer.canvas, 15, 9), [0, 0, 0, 0], 'discarded pixels must never be written');
    assert.ok(
      engine.overlayCanvas._getPixels().every((v) => v === 0),
      'overlay must be cleared when floating content is discarded'
    );
    assert.ok(
      selectionEvents.includes(null),
      'selection change must be announced when floating content is discarded'
    );
    // The lock toggle itself is one history entry; the discard added no extra entry.
    assert.equal(engine.history.currentIndex, historyBeforeLock + 1, 'discard must not create a separate history entry');

    // Tool switch on a locked layer with fresh floating content also discards safely.
    engine.setLayerLocked(activeIndex, false);
    engine.setTool('select');
    paintRect(activeLayer.canvas, 4, 4, 8, 8, RED);
    engine.render();
    engine.commitHistory();

    // Create floating content via paste while the layer is writable...
    SelectionTool.clipboardData = activeLayer.ctx.getImageData(4, 4, 8, 8);
    selectTool.paste(engine);
    assert.equal(selectTool.hasFloatingContent(), true, 'paste creates floating content');

    // ...then lock the layer underneath the floating pixels.
    activeLayer.locked = true;

    const eventsBefore = selectionEvents.length;
    engine.setTool('brush');
    assert.equal(selectTool.hasFloatingContent(), false, 'tool switch against locked layer discards floating content');
    assert.equal(selectTool.selection, null);
    assert.ok(selectionEvents.length > eventsBefore, 'discard during tool switch notifies selection change');
  });

  test('deleted layer: floating content is discarded safely with a selection notification', () => {
    const targetLayer = engine.getActiveLayer();
    liftAndMove({ x0: 4, y0: 4, x1: 12, y1: 12 }, { x: 6, y: 6 }, { x: 16, y: 10 });
    assert.equal(selectTool.hasFloatingContent(), true);
    const layerCount = engine.layers.length;

    engine.deleteLayer(engine.activeLayerIndex);

    assert.equal(engine.layers.length, layerCount - 1);
    assert.equal(selectTool.hasFloatingContent(), false, 'deleting the layer must discard its floating content');
    assert.equal(selectTool.selection, null, 'marquee must not reference a deleted layer');
    assert.ok(
      engine.overlayCanvas._getPixels().every((v) => v === 0),
      'overlay must be empty after layer deletion'
    );
    assert.ok(
      !engine.layers.includes(targetLayer),
      'the target layer must actually be removed'
    );
    assert.ok(
      selectionEvents.includes(null),
      'selection change must be announced when the floating layer is deleted'
    );
  });

  test('export: committed floating pixels are included; uncommitted overlay content is never exported', () => {
    // Uncommitted floating content must stay out of both full and selection exports.
    liftAndMove({ x0: 4, y0: 4, x1: 12, y1: 12 }, { x: 6, y: 6 }, { x: 16, y: 10 });
    assert.equal(selectTool.hasFloatingContent(), true);

    const uncommittedFull = engine.getCompositeCanvas();
    assert.deepEqual(
      pixelAt(uncommittedFull, 15, 9),
      [255, 255, 255, 255],
      'uncommitted floating pixels must not appear in the full-image composite (only background shows)'
    );
    assert.equal(
      pixelAt(uncommittedFull, 15, 9)[0],
      255,
      'no red channel contribution from uncommitted overlay content'
    );
    assert.deepEqual(
      pixelAt(uncommittedFull, 5, 5),
      [255, 255, 255, 255],
      'the lift hole must be reflected in the composite (overlay is not composited)'
    );

    const floatingRect = { ...selectTool.selection };
    const uncommittedCrop = getSelectionCompositeCanvas(engine, floatingRect);
    assert.deepEqual(
      pixelAt(uncommittedCrop.canvas, 1, 1),
      [255, 255, 255, 255],
      'selection export must not include uncommitted overlay content'
    );
    assert.notDeepEqual(
      pixelAt(uncommittedCrop.canvas, 1, 1),
      [255, 0, 0, 255],
      'selection export must not leak the red floating pixels'
    );

    // Commit via tool switch, then both exports must contain the moved red pixels.
    engine.setTool('brush');
    assert.equal(selectTool.hasFloatingContent(), false);

    const committedFull = engine.getCompositeCanvas();
    assert.deepEqual(
      pixelAt(committedFull, 15, 9),
      [255, 0, 0, 255],
      'full-image export must include committed floating pixels'
    );

    engine.setTool('select');
    selectTool.selection = { x: 14, y: 8, width: 8, height: 8 };
    const committedCrop = getSelectionCompositeCanvas(engine, selectTool.selection);
    assert.equal(committedCrop.width, 8);
    assert.equal(committedCrop.height, 8);
    assert.deepEqual(
      pixelAt(committedCrop.canvas, 1, 1),
      [255, 0, 0, 255],
      'selection export must include committed floating pixels'
    );
  });
});
