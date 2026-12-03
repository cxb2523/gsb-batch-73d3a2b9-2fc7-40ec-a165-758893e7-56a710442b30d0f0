import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exportTiles, exportNativePNG, exportWithPreviewRestore} from './export-image.js';
test('native tiles cover landscape, portrait and irregular images without resize or overlap',()=>{
 for(const [width,height] of [[7680,4320],[4320,7680],[8192,8192],[2573,1801],[11,7]]){
  let area=0;const tiles=[...exportTiles(width,height)];
  for(const t of tiles){assert.ok(t.width<=1024&&t.height<=1024);assert.ok(t.x+t.width<=width&&t.y+t.height<=height);assert.deepEqual(t.region,[t.x/width,1-(t.y+t.height)/height,(t.x+t.width)/width,1-t.y/height]);area+=t.width*t.height;}
  assert.equal(area,width*height);assert.equal(tiles.at(-1).x+tiles.at(-1).width,width);assert.equal(tiles.at(-1).y+tiles.at(-1).height,height);
 }
});

// Minimal document/canvas fakes so the real PNG export pipeline runs in Node
// without a browser, GPU or encoder.
function installFakeDocument({blob = {name:'png'}, context2d = null} = {}) {
 const originalDocument = globalThis.document;
 const created = [];
 globalThis.document = {
  createElement(tag) {
   if (tag !== 'canvas') return {};
   const canvas = {
    width: 0, height: 0,
    getContext(type) {
     if (type !== '2d') return null;
     if (context2d) return context2d;
     return {imageSmoothingEnabled: true, drawImage() {}};
    },
    toBlob(callback) { queueMicrotask(() => callback(blob)); },
   };
   created.push(canvas);
   return canvas;
  },
 };
 return {created, restore() { globalThis.document = originalDocument; }};
}

test('exportNativePNG encodes every tile through the restore wrapper and restores the preview', async () => {
 const dom = installFakeDocument();
 try {
  const preview = {width: 1070, height: 598};
  const rendered = {width: 1024, height: 1024};
  const tileCalls = [];
  const blob = await exportWithPreviewRestore({
   canvas: preview, width: 2048, height: 1024,
   renderTile(tile) {
    tileCalls.push(tile);
    preview.width = tile.width; preview.height = tile.height; // app behaviour
    return rendered;
   },
  });
  assert.equal(blob.name, 'png');
  assert.equal(tileCalls.length, 2); // 2x1 tiles at the default 1024 size
  assert.equal(tileCalls[0].x, 0); assert.equal(tileCalls[1].x, 1024);
  // Preview backing size restored even though the last tile was 1024x1024.
  assert.equal(preview.width, 1070);
  assert.equal(preview.height, 598);
  // The encoder's own full-resolution canvas is released after encoding.
  assert.equal(dom.created[0].width, 1);
  assert.equal(dom.created[0].height, 1);
 } finally {
  dom.restore();
 }
});

test('exportWithPreviewRestore restores the preview when PNG encoding returns no blob', async () => {
 const dom = installFakeDocument({blob: null});
 try {
  const preview = {width: 800, height: 600};
  await assert.rejects(
   exportWithPreviewRestore({
    canvas: preview, width: 1024, height: 1024,
    renderTile(tile) { preview.width = tile.width; preview.height = tile.height; return {}; },
   }),
   /could not encode the full-resolution PNG/
  );
  assert.equal(preview.width, 800);
  assert.equal(preview.height, 600);
 } finally {
  dom.restore();
 }
});

test('exportNativePNG reports allocation failure when the 2D context is unavailable', async () => {
 const dom = installFakeDocument({context2d: null});
 // The fake canvas returns null for getContext('2d'); force it via a wrapper.
 const originalCreate = globalThis.document.createElement.bind(globalThis.document);
 globalThis.document.createElement = tag => {
  const c = originalCreate(tag);
  if (tag === 'canvas') c.getContext = () => null;
  return c;
 };
 try {
  await assert.rejects(
   exportNativePNG({width: 64, height: 64, renderTile: () => ({})}),
   /cannot allocate the full-resolution image/
  );
 } finally {
  dom.restore();
 }
});
