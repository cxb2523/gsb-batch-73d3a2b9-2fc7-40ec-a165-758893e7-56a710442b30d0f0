# GLVis State tests

These tests cover the `State` class in `src/index.js` without a browser or
WebGL. They run on plain Node using the built-in test runner:

```sh
npm test
# or directly
node --test "test/**/*.test.js"
```

## What is faked

`helpers.js` provides everything `State` needs outside a browser:

- **Minimal DOM** — `FakeCanvas` (with a 2D context that records
  `putImageData` calls), `FakeDiv`, `FakeDocument`, a `window` with
  configurable `devicePixelRatio` and a recording `requestAnimationFrame`, and
  an `ImageData` polyfill (Node does not expose `ImageData` globally).
- **Fake `emglvis`** — `createFakeEmglvisModule()` returns an object with the
  emscripten API surface `State` uses (`resizeWindow`, `displayStream`,
  `getScreenBuffer`, `getPNGByteArray`, ...). `loadGlvisWithFake()` injects it
  into the UMD module in place of `./glvis`, so `src/index.js` runs unmodified.
  The fake deliberately mirrors the real module's hazard: `getScreenBuffer`
  returns a **view over one shared native buffer** that the next capture
  overwrites.

## Test files

| File | Focus |
| --- | --- |
| `size-sync.test.js` | logical size, canvas backing store (with `devicePixelRatio`) and renderer size stay in sync through `setSize` and `display`; repeated calls don't stack listeners or start multiple render loops. |
| `buffer-independence.test.js` | `getScreenBufferAsCanvas` bakes an independent `ImageData` copy that survives later screenshots; `getPNGAsB64` follows the current frame and errors explicitly on null/empty PNG data; size desync is reported explicitly. |
| `concurrency.test.js` | operations touching the renderer/screen buffer are serialized. Screenshots and `display` calls issued while a `setSize` is blocked wait for it and observe the final size; failed tasks don't wedge the queue. |

## Deterministic concurrency

The fake emglvis exposes promise "gates" (`setResizeGate`/`releaseResizeGate`,
`setBufferGate`/`releaseBufferGate`) that pause the renderer mid-operation.
Tests open a gate, issue overlapping calls, assert the queued calls have not
run, then release the gate and assert the ordering and final dimensions. This
makes interleavings deterministic instead of relying on timing.
