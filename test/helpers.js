// Copyright (c) 2010-2024, Lawrence Livermore National Security, LLC. Produced
// at the Lawrence Livermore National Laboratory. All Rights reserved. See files
// LICENSE and NOTICE for details. LLNL-CODE-443271.
//
// Test-only fakes: a minimal DOM (no WebGL needed), an ImageData polyfill and
// a controllable fake emglvis module. Everything lives here so the tests
// themselves read as behavior specifications.

const path = require("node:path");
const Module = require("node:module");

// ---------------------------------------------------------------------------
// ImageData polyfill (Node does not provide ImageData as a global here)
// ---------------------------------------------------------------------------
class FakeImageData {
  constructor(data, width, height) {
    if (!(data instanceof Uint8ClampedArray)) {
      throw new TypeError("ImageData: data must be a Uint8ClampedArray");
    }
    if (width === undefined) {
      throw new TypeError("ImageData: width is required");
    }
    height = height === undefined ? data.length / (4 * width) : height;
    if (!Number.isInteger(width) || width <= 0) {
      throw new RangeError("ImageData: bad width");
    }
    if (!Number.isInteger(height) || height <= 0) {
      throw new RangeError("ImageData: bad height");
    }
    if (data.length !== width * height * 4) {
      throw new RangeError("ImageData: data length does not match dimensions");
    }
    this.data = data;
    this.width = width;
    this.height = height;
    this.colorSpace = "srgb";
  }
}

// ---------------------------------------------------------------------------
// Fake 2D canvas context: records the ImageData it receives so tests can read
// pixels back without any real rendering backend.
// ---------------------------------------------------------------------------
class Fake2DContext {
  constructor(canvas) {
    this.canvas = canvas;
    this.put_calls = [];
  }

  putImageData(imdata, dx = 0, dy = 0) {
    // store an independent snapshot of the pixels
    this.put_calls.push({
      x: dx,
      y: dy,
      width: imdata.width,
      height: imdata.height,
      data: new Uint8ClampedArray(imdata.data),
    });
  }

  getImageData(x, y, width, height) {
    const last = this.put_calls[this.put_calls.length - 1];
    if (last) {
      return new FakeImageData(new Uint8ClampedArray(last.data), last.width, last.height);
    }
    return new FakeImageData(
      new Uint8ClampedArray(width * height * 4),
      width,
      height
    );
  }

  drawImage() {}
}

class FakeCanvas {
  constructor() {
    this.id = "";
    this.width = 300;
    this.height = 150;
    this.style = {};
    this.innerHTML = "";
    this.oncontextmenu = null;
    this.listeners = {};
    this.ctx = new Fake2DContext(this);
  }

  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }

  dispatchEvent(type, event) {
    (this.listeners[type] || []).forEach((fn) => fn(event));
  }

  getContext(kind) {
    if (kind !== "2d") {
      // the production code only ever asks for "2d"; there is no WebGL here
      throw new Error(`unexpected context type: ${kind}`);
    }
    return this.ctx;
  }
}

class FakeDiv {
  constructor(id = "glvis-div") {
    this.id = id;
    this.children = [];
    this.focus_calls = 0;
  }

  append(child) {
    this.children.push(child);
  }

  focus() {
    this.focus_calls++;
  }
}

class FakeDocument {
  constructor() {
    this.created = [];
    this.documentElement = { clientWidth: 1024, clientHeight: 768 };
  }

  createElement(tag) {
    let el;
    if (tag === "canvas") {
      el = new FakeCanvas();
    } else {
      el = { tag, style: {}, click() {}, listeners: {} };
      el.addEventListener = function (type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
      };
    }
    this.created.push(el);
    return el;
  }
}

function installDomGlobals(options = {}) {
  const raf_calls = [];
  const cleanup = [];

  globalThis.window = globalThis.window || {};
  globalThis.window.devicePixelRatio =
    options.devicePixelRatio === undefined ? 1 : options.devicePixelRatio;
  globalThis.window.requestAnimationFrame = (cb) => {
    raf_calls.push(cb);
    return raf_calls.length;
  };
  globalThis.window.cancelAnimationFrame = () => {};
  globalThis.window.open = () => ({ location: { href: "" } });
  globalThis.window.crypto = require("node:crypto").webcrypto;
  globalThis.window.innerWidth = 1024;
  globalThis.window.innerHeight = 768;

  globalThis.document = new FakeDocument();
  globalThis.ImageData = FakeImageData;
  // btoa/atob already exist on modern Node

  return {
    raf_calls,
    get document() {
      return globalThis.document;
    },
    restore() {
      cleanup.forEach((fn) => fn());
    },
  };
}

// ---------------------------------------------------------------------------
// Fake emglvis
//
// Mirrors the contract of the real emscripten module that State relies on:
//  * the factory returns a promise resolving to the module instance
//  * getScreenBuffer / getPNGByteArray share ONE native buffer, so a later
//    capture overwrites an earlier view
//  * resizeWindow changes the renderer size
// Extra knobs (gates, forced buffer sizes) let tests drive concurrency and
// desynchronization scenarios deterministically.
// ---------------------------------------------------------------------------
function createFakeEmglvisModule() {
  const calls = {
    resizeWindow: [],
    sendExposeEvent: 0,
    displayStream: [],
    updateStream: [],
    displayParallelStreams: 0,
    updateParallelStreams: 0,
    getScreenBuffer: 0,
    getPNGByteArray: 0,
    setCanvasId: [],
    setKeyboardListeningElementId: [],
    iterVisualization: 0,
    processKey: [],
    processKeys: [],
    getHelpString: 0,
  };

  const g = {
    calls,
    canvas: null,
    frame: 0,
    _backing: null, // persistent native heap shared by all buffer views
    buffer: null, // Uint8Array view over the shared native buffer
    png: null, // Uint8Array "encoded" frame
    _png_force_empty: false,
    _forced_buffer_size: null,
    _resize_gate: null, // {resolve, promise}
    _buffer_gate: null,

    // test controls ---------------------------------------------------------
    setResizeGate() {
      let resolve;
      const promise = new Promise((res) => {
        resolve = res;
      });
      // tests may reject this gate; attach a no-op handler so an unhandled
      // rejection cannot crash the process before the production code sees it
      promise.catch(() => {});
      this._resize_gate = { resolve, promise };
      return promise;
    },

    releaseResizeGate() {
      const gate = this._resize_gate;
      this._resize_gate = null;
      gate.resolve();
    },

    rejectResizeGate(err) {
      const gate = this._resize_gate;
      this._resize_gate = null;
      gate.resolve(Promise.reject(err));
    },

    setBufferGate() {
      let resolve;
      const promise = new Promise((res) => {
        resolve = res;
      });
      promise.catch(() => {});
      this._buffer_gate = { resolve, promise };
      return promise;
    },

    releaseBufferGate() {
      const gate = this._buffer_gate;
      this._buffer_gate = null;
      gate.resolve();
    },

    rejectBufferGate(err) {
      const gate = this._buffer_gate;
      this._buffer_gate = null;
      gate.resolve(Promise.reject(err));
    },

    forceBufferSize(n) {
      this._forced_buffer_size = n;
    },

    // simulate the native encoder returning a zero-length frame
    forceEmptyPng() {
      this._png_force_empty = true;
    },

    // emglvis API surface used by State ------------------------------------
    resizeWindow(w, h) {
      calls.resizeWindow.push([w, h]);
      if (this._resize_gate) {
        return this._resize_gate.promise;
      }
      return Promise.resolve();
    },

    sendExposeEvent() {
      calls.sendExposeEvent++;
    },

    displayStream(data, w, h) {
      calls.displayStream.push([data, w, h]);
      return 0;
    },

    updateStream(data) {
      calls.updateStream.push(data);
      return 0;
    },

    StringArray: class {
      constructor() {
        this.items = [];
      }
      push_back(s) {
        this.items.push(s);
      }
      delete() {}
    },

    displayParallelStreams(streams) {
      calls.displayParallelStreams++;
      return 0;
    },

    updateParallelStreams() {
      calls.updateParallelStreams++;
      return 0;
    },

    setCanvasId(id) {
      calls.setCanvasId.push(id);
    },

    setKeyboardListeningElementId(id) {
      calls.setKeyboardListeningElementId.push(id);
    },

    iterVisualization() {
      calls.iterVisualization++;
    },

    processKey(...args) {
      calls.processKey.push(args);
    },

    processKeys(keys) {
      calls.processKeys.push(keys);
    },

    getHelpString() {
      calls.getHelpString++;
      return "help";
    },

    _currentBufferSize() {
      if (this._forced_buffer_size !== null) {
        return this._forced_buffer_size;
      }
      if (this.canvas) {
        return this.canvas.width * this.canvas.height * 4;
      }
      return 0;
    },

    _renderFrame() {
      this.frame++;
      const size = this._currentBufferSize();
      // The native module owns ONE fixed heap: grow it if needed, otherwise
      // overwrite in place so previously handed-out views keep aliasing the
      // same bytes and observe the new frame.
      if (this._backing === null || this._backing.length < size) {
        this._backing = new Uint8Array(size);
      }
      const backing = this._backing;
      backing.fill(this.frame & 0xff, 0, size);
      for (let i = 0; i < size / 4; i++) {
        backing[i * 4 + 0] = this.frame & 0xff; // R
        backing[i * 4 + 1] = (this.frame * 13 + 5) & 0xff; // G
        backing[i * 4 + 2] = ((i + 1) * 31 + this.frame * 3) & 0xff; // B
        backing[i * 4 + 3] = 255; // A on every pixel
      }
      // the view handed to callers covers exactly the current frame
      this.buffer = new Uint8Array(backing.buffer, 0, size);
      // png "encoding": a fresh byte array derived from the frame
      this.png = new Uint8Array([137, 80, 78, 71, this.frame & 0xff]);
    },

    async getScreenBuffer(flip_y) {
      if (this._buffer_gate) {
        await this._buffer_gate.promise;
      }
      calls.getScreenBuffer++;
      this._renderFrame();
      // hand back a VIEW over the shared buffer, exactly like the real
      // emscripten HEAPU8 subarray
      return new Uint8Array(
        this.buffer.buffer,
        this.buffer.byteOffset,
        this.buffer.byteLength
      );
    },

    getPNGByteArray() {
      calls.getPNGByteArray++;
      if (this._png_force_empty) {
        return new Uint8Array(0);
      }
      // mirror the native module, which encodes the current frame on demand:
      // make sure a frame exists at the current canvas size
      const size = this._currentBufferSize();
      if (size === 0) {
        return null;
      }
      if (
        this.png === null ||
        this.buffer === null ||
        this.buffer.length !== size
      ) {
        this._renderFrame();
      }
      return this.png;
    },
  };

  return g;
}

// Load src/index.js (the webpack UMD wrapper) with "./glvis" replaced by a
// factory returning the given fake module instance.
function loadGlvisWithFake(fakeModule) {
  const indexPath = path.resolve(__dirname, "..", "src", "index.js");
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "./glvis" && parent && parent.filename === indexPath) {
      return function fakeEmglvisFactory() {
        return Promise.resolve(fakeModule);
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[indexPath];
    return require(indexPath);
  } finally {
    Module._load = originalLoad;
  }
}

function makeState(options = {}) {
  const dom = installDomGlobals(options);
  const g = createFakeEmglvisModule();
  const glvis = loadGlvisWithFake(g);
  const div = new FakeDiv(options.divId);
  const state = new glvis.State(div, options.width || 640, options.height || 480);
  return { state, g, div, glvis, dom };
}

// Flush microtask queues so awaited promises inside the State can settle.
async function flushMicrotasks(times = 5) {
  for (let i = 0; i < times; i++) {
    await Promise.resolve();
  }
}

module.exports = {
  FakeImageData,
  FakeCanvas,
  FakeDiv,
  FakeDocument,
  installDomGlobals,
  createFakeEmglvisModule,
  loadGlvisWithFake,
  makeState,
  flushMicrotasks,
};
