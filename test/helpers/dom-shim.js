'use strict';

// Minimal DOM + rAF shim sufficient to load demo/src/demo.js under Node and
// drive its real event handlers (checkbox, number inputs, generated select).

function createCtx2d() {
  const noop = function() {};
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    fill: noop,
    arc: noop,
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    drawImage: noop,
    getImageData: function() { return { data: [] }; },
    putImageData: noop,
  };
}

function createElement(tag, created) {
  const listeners = {};
  const element = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    value: '',
    checked: false,
    textContent: '',
    className: '',
    type: '',
    step: '',
    min: '',
    max: '',
    width: 512,
    height: 256,
    style: {},
    children: [],
    _listeners: listeners,

    addEventListener: function(type, fn) {
      if (!listeners[type]) {
        listeners[type] = [];
      }
      listeners[type].push(fn);
    },
    removeEventListener: function() {},
    dispatch: function(type, event) {
      event = event || {};
      if (!event.target) {
        event.target = element;
      }
      if (typeof event.preventDefault !== 'function') {
        event.preventDefault = function() {};
      }
      const fns = (listeners[type] || []).slice();
      fns.forEach(function(fn) { fn(event); });
    },
    appendChild: function(child) {
      element.children.push(child);
      return child;
    },
    removeChild: function(child) {
      const i = element.children.indexOf(child);
      if (i >= 0) {
        element.children.splice(i, 1);
      }
      return child;
    },
    setAttribute: function() {},
    getAttribute: function() { return null; },
    getContext: function() { return createCtx2d(); },
  };
  created.push(element);
  return element;
}

function createDomShim(FakeAudioContext) {
  const created = [];
  const elements = new Map();

  // Preset the static control values that index.html provides.
  const DEFAULTS = {
    '#auto-gate-spacing': '2.0',
    '#auto-gate-duty': '50',
  };

  const documentShim = {
    createElement: function(tag) {
      return createElement(tag, created);
    },
    createTextNode: function(text) {
      return { nodeType: 3, textContent: String(text) };
    },
    querySelector: function(selector) {
      if (!elements.has(selector)) {
        const el = createElement('div', created);
        if (Object.prototype.hasOwnProperty.call(DEFAULTS, selector)) {
          el.value = DEFAULTS[selector];
        }
        if (selector === '#env-graph') {
          el.tagName = 'CANVAS';
          el.width = 512;
          el.height = 256;
        }
        if (selector === '#auto-gate-enable') {
          el.type = 'checkbox';
          el.checked = false;
        }
        if (selector === '#auto-gate-spacing' || selector === '#auto-gate-duty') {
          el.type = 'number';
        }
        elements.set(selector, el);
      }
      return elements.get(selector);
    },
    querySelectorAll: function() { return []; },
    body: createElement('body', created),
  };

  const windowShim = {
    AudioContext: FakeAudioContext,
    webkitAudioContext: FakeAudioContext,
    addEventListener: function() {},
  };

  const rafIds = { next: 1 };
  const requestAnimationFrame = function() {
    // Intentionally do not invoke the callback: the grapher's draw loop is
    // irrelevant to the gating coordination under test.
    return rafIds.next++;
  };
  const cancelAnimationFrame = function() {};

  return {
    window: windowShim,
    document: documentShim,
    requestAnimationFrame: requestAnimationFrame,
    cancelAnimationFrame: cancelAnimationFrame,
    created: created,
    elements: elements,
  };
}

module.exports = { createDomShim: createDomShim };
