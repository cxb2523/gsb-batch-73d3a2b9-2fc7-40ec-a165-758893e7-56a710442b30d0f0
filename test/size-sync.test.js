// Copyright (c) 2010-2024, Lawrence Livermore National Security, LLC. Produced
// at the Lawrence Livermore National Laboratory. All Rights reserved. See files
// LICENSE and NOTICE for details. LLNL-CODE-443271.
//
// Tests that setSize/display keep logical size, canvas backing-store size
// (including devicePixelRatio) and renderer size in agreement.

const test = require("node:test");
const assert = require("node:assert/strict");
const { makeState, FakeDiv, loadGlvisWithFake, createFakeEmglvisModule, installDomGlobals } = require("./helpers");

test("constructor synchronizes logical, canvas and renderer sizes with dpr=1", async () => {
  const { state, g } = makeState({ width: 640, height: 480, devicePixelRatio: 1 });

  assert.equal(state.logical_width_, 640);
  assert.equal(state.logical_height_, 480);
  assert.equal(state.canvas_.width, 640);
  assert.equal(state.canvas_.height, 480);
  assert.equal(state.canvas_.style.width, "640px");
  assert.equal(state.canvas_.style.height, "480px");
  assert.equal(state.pixel_ratio_, 1);

  // the renderer is only reachable after the async module resolves; setSize
  // is what drives it
  await state.setSize(640, 480);
  assert.deepEqual(g.calls.resizeWindow.at(-1), [640, 480]);
});

test("canvas backing store scales by devicePixelRatio while renderer keeps logical size", async () => {
  const { state, g } = makeState({ width: 200, height: 100, devicePixelRatio: 2.5 });

  assert.equal(state.logical_width_, 200);
  assert.equal(state.logical_height_, 100);
  assert.equal(state.canvas_.width, Math.floor(200 * 2.5));
  assert.equal(state.canvas_.height, Math.floor(100 * 2.5));
  assert.equal(state.canvas_.style.width, "200px");
  assert.equal(state.canvas_.style.height, "100px");

  await state.setSize(300, 150);
  assert.equal(state.logical_width_, 300);
  assert.equal(state.logical_height_, 150);
  assert.equal(state.canvas_.width, 750);
  assert.equal(state.canvas_.height, 375);
  assert.equal(state.canvas_.style.width, "300px");
  assert.equal(state.canvas_.style.height, "150px");
  assert.deepEqual(g.calls.resizeWindow.at(-1), [300, 150]);
});

test("repeated setSize calls keep all three sizes agreeing", async () => {
  const { state, g } = makeState({ devicePixelRatio: 2 });

  await Promise.all([
    state.setSize(100, 50),
    state.setSize(200, 100),
    state.setSize(300, 150),
  ]);

  assert.equal(state.logical_width_, 300);
  assert.equal(state.logical_height_, 150);
  assert.equal(state.canvas_.width, 600);
  assert.equal(state.canvas_.height, 300);
  assert.deepEqual(g.calls.resizeWindow.at(-1), [300, 150]);
  // the constructor never touches the renderer (it resolves later); every
  // requested resize was applied, in call order, none was dropped or merged
  assert.deepEqual(g.calls.resizeWindow, [
    [100, 50],
    [200, 100],
    [300, 150],
  ]);
});

test("display re-applies the current size so streams cannot leave renderer and canvas mismatched", async () => {
  const { state, g } = makeState({ width: 640, height: 480, devicePixelRatio: 2 });

  await state.setSize(800, 600);
  // a stream that internally resizes the renderer to something else
  g.calls.resizeWindow.length = 0;
  await state.display("mesh\nfake stream data");

  // display must restore logical size on the renderer
  assert.deepEqual(g.calls.resizeWindow.at(-1), [800, 600]);
  assert.equal(state.logical_width_, 800);
  assert.equal(state.logical_height_, 600);
  assert.equal(state.canvas_.width, 1600);
  assert.equal(state.canvas_.height, 1200);
  assert.equal(g.canvas, state.canvas_);
});

test("display passes current logical dimensions into the stream call", async () => {
  const { state, g } = makeState({ width: 320, height: 240 });

  await state.display("some stream");
  assert.deepEqual(g.calls.displayStream.at(-1), ["some stream", 320, 240]);

  await state.setSize(400, 300);
  await state.display("another stream");
  assert.deepEqual(g.calls.displayStream.at(-1), ["another stream", 400, 300]);
});

test("repeated display calls do not stack canvas listeners or restart the render loop", async () => {
  const { state, g, dom } = makeState();

  await state.display("stream 1");
  const listenerCountAfterFirst = state.canvas_.listeners.click?.length || 0;
  const rafAfterFirst = dom.raf_calls.length;
  assert.ok(rafAfterFirst >= 1);
  // setCanvasId runs once during setup and once when the vis loop starts;
  // repeated displays must not add any calls beyond those two
  assert.equal(g.calls.setCanvasId.length, 2);
  assert.equal(g.calls.setKeyboardListeningElementId.length, 1);

  await state.display("stream 2");
  await state.display("stream 3");

  assert.equal(state.canvas_.listeners.click?.length || 0, listenerCountAfterFirst);
  // no additional requestAnimationFrame loop was started
  assert.equal(dom.raf_calls.length, rafAfterFirst);
  // setup APIs still ran the same number of times as after the first display
  assert.equal(g.calls.setCanvasId.length, 2);
  assert.equal(g.calls.setKeyboardListeningElementId.length, 1);
  assert.equal(state.emsetup_, true);
  assert.equal(state.vis_loop_started_, true);
});

test("a State built with an externally provided canvas still owns one canvas and one loop", async () => {
  const dom = installDomGlobals({ devicePixelRatio: 1.5 });
  const g = createFakeEmglvisModule();
  const glvis = loadGlvisWithFake(g);
  const div = new FakeDiv("host");
  const external = dom.document.createElement("canvas");

  const state = new glvis.State(div, 120, 90, external);
  assert.equal(state.canvas_, external);
  assert.equal(div.children.length, 1);
  assert.equal(div.children[0], external);

  await state.display("s");
  await state.display("s2");
  assert.equal(dom.raf_calls.length, 1);
  assert.equal(state.canvas_.width, 180);
  assert.equal(state.canvas_.height, 135);
});

test("screenshot right after setSize sees matching canvas and buffer dimensions", async () => {
  const { state } = makeState({ width: 64, height: 48, devicePixelRatio: 2 });

  await state.display("stream");
  await state.setSize(100, 50);
  const shot = await state.getScreenBufferAsCanvas();

  assert.equal(shot.width, 200);
  assert.equal(shot.height, 100);
});
