// Copyright (c) 2010-2024, Lawrence Livermore National Security, LLC. Produced
// at the Lawrence Livermore National Laboratory. All Rights reserved. See files
// LICENSE and NOTICE for details. LLNL-CODE-443271.
//
// Tests the concurrency contract: while a setSize is still in flight, any
// screenshot or new display must be ordered after it, so frames always
// correspond to the final size and can never mix canvas/renderer dimensions.

const test = require("node:test");
const assert = require("node:assert/strict");
const { makeState, flushMicrotasks } = require("./helpers");

test("screenshot requested while setSize is pending waits for the final size", async () => {
  const { state, g } = makeState({ width: 64, height: 48, devicePixelRatio: 2 });
  await state.display("stream");

  // block the renderer resize halfway through setSize
  const gate = g.setResizeGate();
  let resizeSettled = false;
  const sizing = state.setSize(100, 60).then(() => {
    resizeSettled = true;
  });
  await flushMicrotasks();
  assert.equal(resizeSettled, false);

  // canvas already carries the target logical/canvas size...
  assert.equal(state.canvas_.width, 200);
  assert.equal(state.canvas_.height, 120);
  // ...but the renderer resize has not completed yet
  assert.equal(resizeSettled, false);

  const shotPromise = state.getScreenBufferAsCanvas();
  let shotDone = false;
  shotPromise.then(() => {
    shotDone = true;
  });
  await flushMicrotasks();
  // the screenshot is queued behind the pending resize, not racing it
  assert.equal(shotDone, false);

  g.releaseResizeGate();
  const shot = await shotPromise;
  await sizing;

  assert.equal(resizeSettled, true);
  assert.equal(shotDone, true);
  // the frame corresponds to the FINAL canvas size, never the old one
  assert.equal(shot.width, 200);
  assert.equal(shot.height, 120);
  // and the native buffer was allocated at that final size
  assert.equal(g.buffer.length, 200 * 120 * 4);
});

test("getScreenBuffer requested while setSize is pending cannot observe an intermediate size", async () => {
  const { state, g } = makeState({ width: 32, height: 32 });
  await state.display("stream");

  const gate = g.setResizeGate();
  const sizing = state.setSize(50, 40);
  await flushMicrotasks();

  const bufferPromise = state.getScreenBuffer(true);
  let buffer = "pending";
  bufferPromise.then((b) => {
    buffer = b;
  });
  await flushMicrotasks();
  assert.equal(buffer, "pending");

  g.releaseResizeGate();
  buffer = await bufferPromise;
  await sizing;

  // final canvas is 50x40 at dpr 1; buffer matches it exactly
  assert.equal(state.canvas_.width, 50);
  assert.equal(state.canvas_.height, 40);
  assert.equal(buffer.length, 50 * 40 * 4);
});

test("display requested while setSize is pending runs after the resize and keeps the final size", async () => {
  const { state, g } = makeState({ width: 100, height: 100, devicePixelRatio: 2 });
  await state.display("first");
  g.calls.resizeWindow.length = 0;

  const gate = g.setResizeGate();
  const sizing = state.setSize(120, 80);
  await flushMicrotasks();

  const displaying = state.display("second");
  let displayDone = false;
  displaying.then(() => {
    displayDone = true;
  });
  await flushMicrotasks();
  assert.equal(displayDone, false);
  // the new stream cannot start while the resize is in flight: only the
  // initial display has run so far
  assert.equal(g.calls.displayStream.length, 1);
  assert.deepEqual(g.calls.displayStream.at(-1)[0], "first");

  g.releaseResizeGate();
  await displaying;
  await sizing;

  assert.equal(displayDone, true);
  // display used the size that was current when it actually ran
  assert.deepEqual(g.calls.displayStream.at(-1), ["second", 120, 80]);
  // and re-applied it on the renderer after the stream
  assert.deepEqual(g.calls.resizeWindow.at(-1), [120, 80]);
  assert.equal(state.canvas_.width, 240);
  assert.equal(state.canvas_.height, 160);
});

test("rapid setSize -> screenshot -> setSize ordering: every screenshot matches its enqueued size", async () => {
  const { state, g } = makeState({ width: 40, height: 40, devicePixelRatio: 1 });
  await state.display("stream");

  const results = [];
  const p1 = state.setSize(50, 50);
  const p2 = state
    .getScreenBufferAsCanvas()
    .then((c) => results.push({ stage: "shot1", w: c.width, h: c.height }));
  const p3 = state.setSize(70, 30);
  const p4 = state
    .getScreenBufferAsCanvas()
    .then((c) => results.push({ stage: "shot2", w: c.width, h: c.height }));

  await Promise.all([p1, p2, p3, p4]);

  // FIFO: shot1 was enqueued after the 50x50 resize and before 70x30
  assert.deepEqual(results, [
    { stage: "shot1", w: 50, h: 50 },
    { stage: "shot2", w: 70, h: 30 },
  ]);
  // final state agrees across all three size representations
  assert.equal(state.logical_width_, 70);
  assert.equal(state.logical_height_, 30);
  assert.equal(state.canvas_.width, 70);
  assert.equal(state.canvas_.height, 30);
  assert.deepEqual(g.calls.resizeWindow.at(-1), [70, 30]);
});

test("a failed renderer resize does not wedge later operations", async () => {
  const { state, g } = makeState();
  await state.display("stream");

  const gate = g.setResizeGate();
  const failing = state.setSize(111, 222);
  await flushMicrotasks();
  const after = state.getScreenBufferAsCanvas();
  await flushMicrotasks();

  // fail the resize by rejecting its gate promise
  g.rejectResizeGate(new Error("renderer exploded"));
  await assert.rejects(() => failing, /renderer exploded/);

  // the queue survived: the screenshot still completes against the canvas
  const shot = await after;
  assert.ok(shot.width > 0);

  // and a later, healthy setSize works normally
  await state.setSize(333, 111);
  assert.deepEqual(g.calls.resizeWindow.at(-1), [333, 111]);
});

test("concurrent display calls each run fully (setup, stream, resize, callbacks) once", async () => {
  const { state, g, dom } = makeState();
  let callbacks = 0;
  state.registerNewStreamCallback(() => callbacks++);

  await Promise.all([
    state.display("a"),
    state.display("b"),
    state.display("c"),
  ]);

  assert.equal(g.calls.displayStream.length, 3);
  assert.equal(callbacks, 3);
  // render loop still started exactly once
  assert.equal(dom.raf_calls.length, 1);
  assert.equal(g.calls.setKeyboardListeningElementId.length, 1);
});

test("update before first display transparently starts a display", async () => {
  const { state, g } = makeState();

  await state.update("initial");
  assert.equal(g.calls.displayStream.length, 1);
  assert.equal(g.calls.updateStream.length, 0);
  assert.equal(state.emsetup_, true);

  await state.update("next");
  assert.equal(g.calls.updateStream.length, 1);
});

test("blocked screen-buffer capture holds the queue until released, preserving order", async () => {
  const { state, g } = makeState({ width: 24, height: 16 });
  await state.display("stream");

  const bufferGate = g.setBufferGate();
  const stuck = state.getScreenBuffer(true);
  await flushMicrotasks();

  let laterSize = "pending";
  const resize = state.setSize(90, 70).then(() => {
    laterSize = "done";
  });
  await flushMicrotasks();
  assert.equal(laterSize, "pending");

  g.releaseBufferGate();
  const buf = await stuck;
  await resize;

  assert.equal(laterSize, "done");
  // the blocked capture ran while the canvas was still 24x16
  assert.equal(buf.length, 24 * 16 * 4);
  // then the resize applied the new size
  assert.equal(state.canvas_.width, 90);
  assert.equal(state.canvas_.height, 70);
});
