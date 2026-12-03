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

/**
 * Minimal in-memory raster canvas + DOM harness that is accurate enough to
 * drive the real CanvasEngine / SelectionTool / History code under Node.
 *
 * The mock canvas keeps a Uint8ClampedArray RGBA pixel buffer and implements
 * the subset of the CanvasRenderingContext2D API the engine relies on
 * (drawImage with source/destination rects, clearRect, fillRect, get/put
 * ImageData, save/restore state, and dashed stroke bookkeeping).
 */

function parseColor(style) {
  if (typeof style !== 'string') return { r: 0, g: 0, b: 0, a: 1 };
  let hex = style.trim();
  if (hex.startsWith('#')) hex = hex.slice(1);
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (hex.length !== 6 && hex.length !== 8) {
    return { r: 0, g: 0, b: 0, a: 1 };
  }
  const num = parseInt(hex, 16);
  if (Number.isNaN(num)) return { r: 0, g: 0, b: 0, a: 1 };
  if (hex.length === 8) {
    return {
      r: (num >> 24) & 255,
      g: (num >> 16) & 255,
      b: (num >> 8) & 255,
      a: (num & 255) / 255,
    };
  }
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255, a: 1 };
}

export function createRasterCanvas(initialWidth = 10, initialHeight = 10) {
  let width = initialWidth;
  let height = initialHeight;
  let pixels = new Uint8ClampedArray(width * height * 4);

  const stateStack = [];
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let imageSmoothingEnabled = true;

  const inBounds = (x, y) => x >= 0 && y >= 0 && x < width && y < height;

  const ctx = {
    canvas: null,
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v) {
      globalCompositeOperation = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v) {
      lineWidth = v;
    },
    get imageSmoothingEnabled() {
      return imageSmoothingEnabled;
    },
    set imageSmoothingEnabled(v) {
      imageSmoothingEnabled = v;
    },
    lineDashOffset: 0,
    save() {
      stateStack.push({ globalAlpha, globalCompositeOperation, fillStyle, strokeStyle, lineWidth });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) Object.assign(ctx, prev);
    },
    clearRect(x, y, rectW, rectH) {
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + rectW));
      const y1 = Math.min(height, Math.ceil(y + rectH));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const idx = (py * width + px) * 4;
          pixels[idx] = 0;
          pixels[idx + 1] = 0;
          pixels[idx + 2] = 0;
          pixels[idx + 3] = 0;
        }
      }
    },    fillRect(x, y, rectW, rectH) {
      const color = parseColor(fillStyle);
      const alpha = Math.max(0, Math.min(1, color.a * globalAlpha));
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + rectW));
      const y1 = Math.min(height, Math.ceil(y + rectH));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          if (!inBounds(px, py)) continue;
          const idx = (py * width + px) * 4;
          if (globalCompositeOperation === 'destination-out') {
            pixels[idx + 3] = Math.round(pixels[idx + 3] * (1 - alpha));
            continue;
          }
          const srcA = alpha;
          const dstA = pixels[idx + 3] / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA <= 0) continue;
          pixels[idx] = Math.round((color.r * srcA + pixels[idx] * dstA * (1 - srcA)) / outA);
          pixels[idx + 1] = Math.round((color.g * srcA + pixels[idx + 1] * dstA * (1 - srcA)) / outA);
          pixels[idx + 2] = Math.round((color.b * srcA + pixels[idx + 2] * dstA * (1 - srcA)) / outA);
          pixels[idx + 3] = Math.round(outA * 255);
        }
      }
    },
    drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh) {
      // Support both 3-arg (image, dx, dy) and 9-arg forms.
      if (arguments.length === 3) {
        dx = sx;
        dy = sy;
        sx = 0;
        sy = 0;
        sw = src.width;
        sh = src.height;
        dw = src.width;
        dh = src.height;
      }
      const srcCtx = src.getContext('2d');
      const srcPixels = srcCtx._getPixels();
      for (let py = 0; py < dh; py++) {
        const srcY = Math.floor(sy + (py * sh) / dh);
        const destY = Math.floor(dy + py);
        if (destY < 0 || destY >= height || srcY < 0 || srcY >= src.height) continue;
        for (let px = 0; px < dw; px++) {
          const srcX = Math.floor(sx + (px * sw) / dw);
          const destX = Math.floor(dx + px);
          if (destX < 0 || destX >= width || srcX < 0 || srcX >= src.width) continue;
          const srcIdx = (srcY * src.width + srcX) * 4;
          const dstIdx = (destY * width + destX) * 4;
          const srcA = (srcPixels[srcIdx + 3] / 255) * globalAlpha;
          if (srcA <= 0) continue;
          if (globalCompositeOperation === 'destination-out') {
            pixels[dstIdx + 3] = Math.round(pixels[dstIdx + 3] * (1 - srcA));
            continue;
          }
          const dstA = pixels[dstIdx + 3] / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA <= 0) continue;
          pixels[dstIdx] = Math.round(
            (srcPixels[srcIdx] * srcA + pixels[dstIdx] * dstA * (1 - srcA)) / outA
          );
          pixels[dstIdx + 1] = Math.round(
            (srcPixels[srcIdx + 1] * srcA + pixels[dstIdx + 1] * dstA * (1 - srcA)) / outA
          );
          pixels[dstIdx + 2] = Math.round(
            (srcPixels[srcIdx + 2] * srcA + pixels[dstIdx + 2] * dstA * (1 - srcA)) / outA
          );
          pixels[dstIdx + 3] = Math.round(outA * 255);
        }
      }
    },
    getImageData(x, y, reqW, reqH) {
      const data = new Uint8ClampedArray(reqW * reqH * 4);
      for (let py = 0; py < reqH; py++) {
        for (let px = 0; px < reqW; px++) {
          const sx = Math.floor(x) + px;
          const sy = Math.floor(y) + py;
          const dstIdx = (py * reqW + px) * 4;
          if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
            const srcIdx = (sy * width + sx) * 4;
            data[dstIdx] = pixels[srcIdx];
            data[dstIdx + 1] = pixels[srcIdx + 1];
            data[dstIdx + 2] = pixels[srcIdx + 2];
            data[dstIdx + 3] = pixels[srcIdx + 3];
          }
        }
      }
      return { width: reqW, height: reqH, data };
    },
    createImageData(reqW, reqH) {
      return { width: reqW, height: reqH, data: new Uint8ClampedArray(reqW * reqH * 4) };
    },
    putImageData(imageData, dx = 0, dy = 0) {
      for (let py = 0; py < imageData.height; py++) {
        for (let px = 0; px < imageData.width; px++) {
          const destX = Math.floor(dx) + px;
          const destY = Math.floor(dy) + py;
          if (!inBounds(destX, destY)) continue;
          const srcIdx = (py * imageData.width + px) * 4;
          const dstIdx = (destY * width + destX) * 4;
          pixels[dstIdx] = imageData.data[srcIdx];
          pixels[dstIdx + 1] = imageData.data[srcIdx + 1];
          pixels[dstIdx + 2] = imageData.data[srcIdx + 2];
          pixels[dstIdx + 3] = imageData.data[srcIdx + 3];
        }
      }
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    arc() {},
    fill() {},
    stroke() {},
    strokeRect() {},
    setLineDash() {},
    getLineDash() {
      return [];
    },
    _getPixels() {
      return pixels;
    },
  };

  const canvas = {
    style: {},
    get width() {
      return width;
    },
    set width(v) {
      width = v;
      pixels = new Uint8ClampedArray(width * height * 4);
      // Re-binding would invalidate a previously handed-out 2D context, which
      // never happens for a real canvas. Instead keep the context object
      // stable and have it read the live buffer through this accessor.
      ctx.canvas = canvas;
    },
    get height() {
      return height;
    },
    set height(v) {
      height = v;
      pixels = new Uint8ClampedArray(width * height * 4);
      ctx.canvas = canvas;
    },
    getContext() {
      ctx.canvas = canvas;
      return ctx;
    },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width, height, right: width, bottom: height };
    },
    toBlob(cb) {
      cb({ size: pixels.length });
    },
    _getPixels() {
      return pixels;
    },
    _getContext() {
      return ctx;
    },
  };
  return canvas;
}

export function installMockDom(canvasWidth = 10, canvasHeight = 10) {
  const listeners = new Map();

  function createElement(tag) {
    if (tag === 'canvas') {
      return createRasterCanvas(canvasWidth, canvasHeight);
    }
    return {
      tagName: String(tag).toUpperCase(),
      style: {},
      dataset: {},
      children: [],
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains() {
          return false;
        },
      },
      setAttribute() {},
      getAttribute() {
        return null;
      },
      removeAttribute() {},
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      remove() {},
      addEventListener() {},
      removeEventListener() {},
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      },
    };
  }

  const documentMock = {
    body: createElement('body'),
    documentElement: createElement('html'),
    createElement,
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };

  const windowMock = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    dispatchEvent() {},
  };

  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    ResizeObserver: globalThis.ResizeObserver,
    HTMLElement: globalThis.HTMLElement,
    TouchEvent: globalThis.TouchEvent,
    navigator: globalThis.navigator,
  };

  globalThis.document = documentMock;
  globalThis.window = windowMock;
  // No real animation loop under Node: the marching-ants raf simply never ticks.
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.HTMLElement = class HTMLElement {};
  Object.defineProperty(globalThis, 'navigator', {
    value: { platform: 'Win32' },
    configurable: true,
  });

  return {
    document: documentMock,
    window: windowMock,
    restore() {
      globalThis.document = previous.document;
      globalThis.window = previous.window;
      globalThis.requestAnimationFrame = previous.requestAnimationFrame;
      globalThis.cancelAnimationFrame = previous.cancelAnimationFrame;
      globalThis.ResizeObserver = previous.ResizeObserver;
      globalThis.HTMLElement = previous.HTMLElement;
      Object.defineProperty(globalThis, 'navigator', {
        value: previous.navigator,
        configurable: true,
      });
    },
  };
}

export function paintRect(canvas, x, y, rectW, rectH, color) {
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.fillStyle = color;
  ctx.fillRect(x, y, rectW, rectH);
  ctx.restore();
}

export function pixelAt(canvas, x, y) {
  const idx = (y * canvas.width + x) * 4;
  const pixels = canvas._getPixels();
  return [pixels[idx], pixels[idx + 1], pixels[idx + 2], pixels[idx + 3]];
}
