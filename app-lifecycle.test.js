// app-lifecycle.test.js — drives the REAL app.js in Node with fake DOM/WebGL
// and a controllable depth-model stub (test-support/depth-model-stub.mjs).
// No real model, network or GPU. It verifies the refactored wiring end to end:
//   1. switching images discards a late depth result and releases textures/URLs
//   2. depth arriving during an export is deferred until the export settles
//   3. a failed tile render restores the preview canvas size and re-renders
// plus undo/redo participating in the same revision gate.
//
// The race rules themselves are also covered as pure unit tests in
// lifecycle.test.js and export-image.test.js.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';

register(new URL('./test-support/vendor-stub-loader.mjs', import.meta.url).href);
const stub = await import(new URL('./test-support/depth-model-stub.mjs', import.meta.url).href);

// The app logs the deliberately triggered export failure via console.error;
// the test asserts the user-visible recovery instead, so keep the reporter
// output clean.
console.error = () => {};

// The app schedules a 60s revocation for the exported download URL. Neutralize
// only long timers so the suite exits promptly; all short yield timers stay
// real.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
globalThis.setTimeout = (fn, ms, ...args) => {
  if (typeof ms === 'number' && ms >= 60000) return {__longTimer: true};
  return realSetTimeout(fn, ms, ...args);
};

function check(name, cond, extra = '') {
  assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
}
const sleep = ms => new Promise(r => realSetTimeout(r, ms));
const flush = (ms = 30) => sleep(ms);

// ---------------- WebGL fake: records the resource lifecycle ----------------
const glLog = [];
const createdTextures = [];
const deletedTextures = [];
let texSeq = 0;
const glState = {failErrorOnce: false};
const gl = new Proxy({
  NO_ERROR: 0,
  getParameter: () => 8192,
  getExtension: () => null, // force the unsigned-byte texture path
  getShaderParameter: () => true,
  getProgramParameter: () => true,
  getShaderInfoLog: () => '',
  getProgramInfoLog: () => '',
  createShader: () => ({__shader: true}),
  createProgram: () => ({__program: true}),
  createBuffer: () => ({__buffer: true}),
  createTexture: () => { const t = {__tex: ++texSeq}; createdTextures.push(t); return t; },
  getAttribLocation: () => 0,
  getUniformLocation: () => ({__uniform: true}),
  isContextLost: () => false,
  getError: () => {
    if (glState.failErrorOnce) { glState.failErrorOnce = false; return 0x0502; }
    return 0;
  },
  deleteTexture: t => { deletedTextures.push(t); glLog.push({t: 'delete', id: t?.__tex}); },
  texImage2D: (...args) => {
    const source = args.at(-1);
    glLog.push({t: 'texImage2D', tag: source?.__tag ?? null, w: source?.width ?? null, h: source?.height ?? null});
  },
  drawArrays: () => glLog.push({t: 'draw'}),
  activeTexture: u => glLog.push({t: 'active', unit: u}),
}, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (typeof prop === 'string' && /^[A-Z0-9_]+$/.test(prop)) return 1;
    return () => {};
  },
});

// ---------------- Minimal DOM fakes ----------------
function make2DContext(canvas) {
  return {
    canvas, fillStyle: '', strokeStyle: '', font: '', imageSmoothingEnabled: false,
    fillRect() {}, fillText() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    closePath() {}, fill() {}, stroke() {}, scale() {}, transform() {}, save() {}, restore() {},
    setLineDash() {}, drawImage() {}, putImageData() {},
    getImageData(x, y, w, h) {
      return {data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4), width: w, height: h};
    },
  };
}
function makeEl(tag = 'div') {
  return {
    tagName: String(tag).toUpperCase(),
    style: {setProperty() {}},
    dataset: {},
    classList: {
      _set: new Set(),
      add(...c) { c.forEach(x => this._set.add(x)); },
      remove(...c) { c.forEach(x => this._set.delete(x)); },
      toggle(c, f) { if (f === undefined) f = !this._set.has(c); f ? this._set.add(c) : this._set.delete(c); return f; },
      contains(c) { return this._set.has(c); },
    },
    children: [],
    width: 0, height: 0, hidden: false, disabled: false, checked: false,
    value: '', textContent: '', innerHTML: '', href: '', download: '', inert: false, files: [],
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    append(child) { this.children.push(child); return child; },
    replaceChildren(...kids) { this.children.length = 0; if (kids.length) this.children.push(...kids); },
    appendChild(child) { this.children.push(child); return child; },
    querySelector() { return makeEl('div'); },
    querySelectorAll() { return []; },
    setPointerCapture() {}, releasePointerCapture() {}, focus() {}, blur() {},
    click() { this.onclick?.({}); },
    getContext(type) {
      if (type === '2d') return make2DContext(this);
      if (type === 'webgl2') return gl;
      return null;
    },
    toDataURL() { return 'data:image/png;base64,FAKE'; },
    toBlob(cb) { this._blobCallback = cb; },
  };
}
const registry = new Map();
const createdElements = [];
const createdCanvases = [];
const lookNames = ['amir', 'soft', 'sculpt', 'split', 'rim', 'rembrandt', 'butterfly', 'threepoint'];
const lookButtons = lookNames.map(name => { const b = makeEl('button'); b.dataset.look = name; return b; });
const renderCanvas = makeEl('canvas');
const stage = makeEl('div'); stage.clientWidth = 1070; stage.clientHeight = 598;
globalThis.document = {
  body: makeEl('body'),
  documentElement: makeEl('html'),
  createElement(tag) {
    const el = makeEl(tag);
    createdElements.push(el);
    if (String(tag).toLowerCase() === 'canvas') createdCanvases.push(el);
    return el;
  },
  querySelector(sel) {
    if (sel === '#render') return renderCanvas;
    if (sel === '#stage') return stage;
    if (!registry.has(sel)) registry.set(sel, makeEl('element'));
    return registry.get(sel);
  },
  querySelectorAll(sel) { return sel === '[data-look]' ? lookButtons : []; },
  addEventListener() {}, removeEventListener() {},
};

const windowFake = new EventTarget();
globalThis.window = windowFake;
globalThis.location = {href: 'http://127.0.0.1:4197/'};
globalThis.devicePixelRatio = 1;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
const rafQueue = [];
globalThis.requestAnimationFrame = cb => { rafQueue.push(cb); return rafQueue.length; };
globalThis.cancelAnimationFrame = () => {};
function pumpFrame() { const cb = rafQueue.shift(); if (cb) cb(performance.now()); }

const revokedURLs = [];
let urlSeq = 0;
class FakeURL extends URL {
  static createObjectURL() { return 'blob:fake/' + (++urlSeq); }
  static revokeObjectURL(u) { revokedURLs.push(u); }
}
globalThis.URL = FakeURL;

class FakeImage {
  constructor() { this.width = 0; this.height = 0; this._src = null; }
  set src(v) {
    this._src = v;
    queueMicrotask(() => { this.width = 32; this.height = 24; this.onload?.(); });
  }
  get src() { return this._src; }
}
globalThis.Image = FakeImage;

// The preset is loaded over fetch at module top level; serve the real file.
const {readFileSync} = await import('node:fs');
const preset = JSON.parse(readFileSync(new URL('./presets/amir-studio.json', import.meta.url), 'utf8'));
globalThis.fetch = async () => ({ok: true, json: async () => preset});

// ---------------- Load the real application ----------------
await import(new URL('./app.js', import.meta.url).href);
const ls = windowFake.lightStudio;
assert.ok(ls, 'app.js exposes window.lightStudio diagnostics');
await flush(50); // let the boot-time prepareModel() settle against the stub

const imageFile = globalThis.document.querySelector('#imageFile');
const exportBtn = globalThis.document.querySelector('#export');
const estimateBtn = globalThis.document.querySelector('#estimate');
const undoBtn = globalThis.document.querySelector('#undo');
const redoBtn = globalThis.document.querySelector('#redo');
const statusEl = globalThis.document.querySelector('#status');

async function uploadFile(name) {
  const file = {name, type: 'image/png'};
  imageFile.files = [file];
  imageFile.onchange({target: {files: [file], value: ''}});
  await flush(30);
}
const texTags = () => glLog.filter(e => e.t === 'texImage2D').map(e => e.tag);
const drawCount = () => glLog.filter(e => e.t === 'draw').length;

test('app.js lifecycle: stale switch result dropped, export-deferred depth flushed, failed export restores preview', async () => {
  // ===== Scenario 1: switch image while A depth is in flight ==============
  const ctrlA = stub.armDepth('A', 32, 24);
  await uploadFile('a.png');
  assert.deepEqual(ls.getState().imageSize, [32, 24]);
  check('A opens revision 1', ls.getState().revision === 1, `rev=${ls.getState().revision}`);
  check('A starts in relief (neutral depth)', ls.getState().depthKind === 'relief');
  check('filename shown', globalThis.document.querySelector('#filename').textContent === 'a.png');
  check('export enabled after image load', exportBtn.disabled === false);
  check('no textures deleted on first install', deletedTextures.length === 0, `deleted=${deletedTextures.length}`);
  const [maskA, photoA, depthNeutralA] = createdTextures.slice(0, 3);
  assert.ok(maskA && photoA && depthNeutralA, 'A created mask/photo/depth textures');

  // Switch to B while A's model result is pending.
  const ctrlB = stub.armDepth('B', 16, 12);
  await uploadFile('b.png');
  check('B opens revision 2', ls.getState().revision === 2);
  check('B still relief until depth arrives', ls.getState().depthKind === 'relief');
  check('A textures deleted on switch', [maskA, photoA, depthNeutralA].every(t => deletedTextures.includes(t)),
    `deleted ids=${deletedTextures.map(t => t.__tex)}`);
  check('both upload object URLs revoked', revokedURLs.length === 2, `revoked=${JSON.stringify(revokedURLs)}`);
  check('B estimate coalesced; controller stays queued until A settles', stub.pendingCount() === 1, `pending=${stub.pendingCount()}`);

  // A's late result is rejected by the version gate and never uploads.
  ctrlA.resolve();
  await flush(40);
  check('stale A depth never uploaded', !texTags().includes('depth-A'), `tags=${JSON.stringify(texTags())}`);
  check('state stays relief after stale A', ls.getState().depthKind === 'relief');

  // The coalesced B estimate runs and applies.
  ctrlB.resolve();
  await flush(40);
  check('B depth applied', ls.getState().depthKind === 'estimated', `kind=${ls.getState().depthKind}`);
  check('B depth texture uploaded with B tag', texTags().at(-1) === 'depth-B', `tags=${JSON.stringify(texTags())}`);
  check('neutral B depth texture replaced', deletedTextures.includes(createdTextures[5]),
    `deleted=${deletedTextures.map(t => t.__tex)} created=${createdTextures.map(t => t.__tex)}`);
  check('texture deletions are unique', new Set(deletedTextures).size === deletedTextures.length);

  // ===== Scenario 2: depth during export is deferred then flushed =========
  const ctrlC = stub.armDepth('C', 10, 8);
  estimateBtn.onclick();
  await flush(20);

  const exportLogStart = glLog.length;
  exportBtn.onclick();
  await flush(40); // export reaches the controlled toBlob wait
  const outputCanvas = createdCanvases.at(-1);
  check('export marks session exporting', ls.getState().exporting === true);
  check('preview canvas temporarily resized to tile (32x24)', renderCanvas.width === 32 && renderCanvas.height === 24,
    `canvas=${renderCanvas.width}x${renderCanvas.height}`);
  check('export tile issued a draw', drawCount() > 0);
  check('encoder is waiting on controlled blob', typeof outputCanvas._blobCallback === 'function');

  // Undo/redo entry is gated while an export owns the session.
  undoBtn.onclick();
  check('undo ignored while exporting (revision unchanged)', ls.getState().revision === 2, `rev=${ls.getState().revision}`);

  // Depth C arrives inside the export window: parked, no texture write.
  ctrlC.resolve();
  await flush(20);
  check('C delivery parked as pending', ls.lifecycle.pendingDepth?.revision === 2);
  check('C depth not uploaded during export', !texTags().includes('depth-C'), `tags=${JSON.stringify(texTags())}`);
  check('canvas still tile-sized while export held', renderCanvas.width === 32);

  // Release the encoder: restore -> gate close -> flush C -> resize/redraw.
  outputCanvas._blobCallback({size: 7, type: 'image/png'});
  await flush(60);
  check('export cleared exporting flag', ls.getState().exporting === false);
  check('preview size restored to 1070x598', renderCanvas.width === 1070 && renderCanvas.height === 598,
    `canvas=${renderCanvas.width}x${renderCanvas.height}`);
  check('parked C depth flushed after export', texTags().includes('depth-C'), `tags=${JSON.stringify(texTags())}`);
  const cIndex = glLog.findIndex(e => e.t === 'texImage2D' && e.tag === 'depth-C');
  const exportDrawIndex = glLog.findIndex((e, i) => i >= exportLogStart && e.t === 'draw');
  check('C texture upload happens after the export tile draw', cIndex > exportDrawIndex, `c=${cIndex} draw=${exportDrawIndex}`);
  const anchor = createdElements.filter(e => e.tagName === 'A').at(-1);
  check('download keeps original-resolution filename', anchor && anchor.download === 'light-studio-32x24.png',
    `download=${anchor?.download}`);
  pumpFrame();
  check('preview frame draws after export settlement', glLog.at(-1).t === 'draw');

  // ===== Scenario 3: failed tile render restores the preview ==============
  glState.failErrorOnce = true; // next gl.getError() reports an error
  exportBtn.onclick();
  await flush(50);
  check('failed export clears exporting flag', ls.getState().exporting === false);
  check('preview size restored after render failure', renderCanvas.width === 1070 && renderCanvas.height === 598,
    `canvas=${renderCanvas.width}x${renderCanvas.height}`);
  check('status reports export failure', /Export failed/.test(statusEl.textContent), `status=${statusEl.textContent}`);
  check('export button re-enabled', exportBtn.disabled === false);
  check('body inert cleared', globalThis.document.body.inert === false);
  const logAfterFailSettle = glLog.length;
  pumpFrame(); // the outer finally set dirty=true -> the frame loop redraws
  check('preview re-renders after failed export', glLog.length > logAfterFailSettle && glLog.at(-1).t === 'draw',
    `draws=${drawCount()}`);

  // ===== Undo / redo share the revision + resource lifecycle ==============
  undoBtn.onclick(); // undo B -> A (A snapshot keeps its neutral depth)
  await flush(20);
  check('undo bumps revision to 3', ls.getState().revision === 3, `rev=${ls.getState().revision}`);
  check('undo restores A relief kind', ls.getState().depthKind === 'relief');
  check('undo releases B textures (mask/photo/depth)',
    [createdTextures[3], createdTextures[4], createdTextures[7]].every(t => deletedTextures.includes(t)),
    `deleted=${deletedTextures.map(t => t.__tex)}`);
  pumpFrame();
  redoBtn.onclick(); // redo -> B
  await flush(20);
  check('redo bumps revision to 4', ls.getState().revision === 4, `rev=${ls.getState().revision}`);
  check('redo restores B estimated depth', ls.getState().depthKind === 'estimated');
});
