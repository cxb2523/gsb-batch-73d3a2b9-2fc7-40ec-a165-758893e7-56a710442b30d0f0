// Copyright (c) 2010-2024, Lawrence Livermore National Security, LLC. Produced
// at the Lawrence Livermore National Laboratory. All Rights reserved. See files
// LICENSE and NOTICE for details. LLNL-CODE-443271.
//
// Tests that screenshots bake an independent copy of the current frame (the
// shared native buffer gets overwritten by later captures) and that PNG
// export is frame-current with explicit empty-data errors.

const test = require("node:test");
const assert = require("node:assert/strict");
const { makeState, flushMicrotasks } = require("./helpers");

test("getScreenBufferAsCanvas returns a canvas whose pixels match the current frame", async () => {
  const { state } = makeState({ width: 4, height: 2, devicePixelRatio: 1 });
  await state.display("stream");

  const can = await state.getScreenBufferAsCanvas();
  assert.equal(can.width, 4);
  assert.equal(can.height, 2);

  const put = can.ctx.put_calls;
  assert.equal(put.length, 1);
  assert.equal(put[0].width, 4);
  assert.equal(put[0].height, 2);
  assert.equal(put[0].data.length, 4 * 2 * 4);
  // alpha channel is fully opaque on every pixel
  for (let p = 0; p < 8; p++) {
    assert.equal(put[0].data[p * 4 + 3], 255);
  }
});

test("a captured canvas stays valid after later screenshots overwrite the shared buffer", async () => {
  const { state, g } = makeState({ width: 4, height: 2, devicePixelRatio: 1 });
  await state.display("stream");

  const first = await state.getScreenBufferAsCanvas();
  const firstPixels = new Uint8ClampedArray(first.ctx.put_calls[0].data);
  const frameAtFirst = g.frame;
  assert.ok(frameAtFirst >= 1);

  // more captures overwrite the single native screen buffer each time
  const second = await state.getScreenBufferAsCanvas();
  const third = await state.getScreenBufferAsCanvas();
  assert.ok(g.frame > frameAtFirst);

  // the first canvas still shows the frame it was taken with
  assert.deepEqual(
    Array.from(first.ctx.put_calls[0].data),
    Array.from(firstPixels)
  );
  // and it differs from the later frames (frame byte fills the buffer)
  const laterPixels = third.ctx.put_calls[0].data;
  assert.notEqual(firstPixels[0], laterPixels[0]);
  assert.notEqual(second, first);
});

test("two consecutive screenshots are independent objects with independent pixel storage", async () => {
  const { state } = makeState({ width: 8, height: 8 });
  await state.display("stream");

  const a = await state.getScreenBufferAsCanvas();
  const b = await state.getScreenBufferAsCanvas();

  assert.notEqual(a, b);
  assert.notEqual(a.ctx.put_calls[0].data, b.ctx.put_calls[0].data);
  assert.notEqual(
    a.ctx.put_calls[0].data.buffer,
    b.ctx.put_calls[0].data.buffer
  );

  // mutating one copy cannot affect the other
  a.ctx.put_calls[0].data[0] = 123;
  assert.notEqual(b.ctx.put_calls[0].data[0], 123);
});

test("getScreenBuffer raw view is documented-aliased: later captures overwrite it", async () => {
  const { state, g } = makeState({ width: 4, height: 1 });
  await state.display("stream");

  const raw = await state.getScreenBuffer(false);
  // green channel of pixel 0 is frame*13+5, so it changes with every frame
  const firstGreen = raw[1];
  const firstFrame = g.frame;
  await state.getScreenBuffer(false);

  // the raw view aliases the native buffer: its contents were replaced
  assert.notEqual(raw[1], firstGreen);
  assert.equal(g.frame, firstFrame + 1);
  assert.equal(raw[1], (g.frame * 13 + 5) & 0xff);
});

test("getPNGAsB64 encodes the current frame and changes with new frames", async () => {
  const { state, g } = makeState();
  await state.display("stream");

  const png1 = await state.getPNGAsB64();
  assert.equal(typeof png1, "string");
  assert.ok(png1.length > 0);
  const frame1 = g.frame;

  // a fresh screenshot renders a new frame; the PNG must follow it
  await state.getScreenBuffer(true);
  const png2 = await state.getPNGAsB64();
  assert.notEqual(png1, png2);
  assert.ok(g.frame > frame1);

  // decode back and check the signature bytes survived base64 round-trip
  const bytes = Uint8Array.from(Buffer.from(png2, "base64"));
  assert.deepEqual(Array.from(bytes.slice(0, 4)), [137, 80, 78, 71]);
});

test("getPNGURL prefixes a data URL", async () => {
  const { state } = makeState();
  await state.display("stream");
  const url = await state.getPNGURL();
  assert.ok(url.startsWith("data:image/png;base64,"));
});

test("getPNGAsB64 throws an explicit error when no frame has been rendered", async () => {
  const { state, g } = makeState();
  // never displayed anything: the fake reports null like the native module
  assert.equal(g.png, null);

  await assert.rejects(
    () => state.getPNGAsB64(),
    /png data is empty/
  );
});

test("getPNGAsB64 throws an explicit error when the encoded buffer is empty", async () => {
  const { state, g } = makeState();
  await state.display("stream");
  g.forceEmptyPng();

  await assert.rejects(
    () => state.getPNGAsB64(),
    /png data is empty/
  );
});

test("mismatched screen buffer and canvas sizes produce an explicit error", async () => {
  const { state, g } = makeState({ width: 16, height: 16 });
  await state.display("stream");
  // simulate a native/renderer desync: buffer no longer matches the canvas
  g.forceBufferSize(16 * 8 * 4);

  await assert.rejects(
    () => state.getScreenBufferAsCanvas(),
    /screen buffer size .* does not match canvas size/
  );
  g.forceBufferSize(null);
});

test("screenshots settle even when fired in a tight concurrent burst", async () => {
  const { state } = makeState({ width: 10, height: 10 });
  await state.display("stream");

  const shots = await Promise.all(
    Array.from({ length: 12 }, () => state.getScreenBufferAsCanvas())
  );
  assert.equal(shots.length, 12);
  const allSameSize = shots.every((c) => c.width === 10 && c.height === 10);
  assert.ok(allSameSize);
  const unique = new Set(shots);
  assert.equal(unique.size, 12);
  await flushMicrotasks();
});
