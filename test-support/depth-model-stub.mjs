// Test-only stand-in for @huggingface/transformers used by app-lifecycle.test.js.
// Each depth estimation call shifts the next armed controller and awaits its
// promise, so a test can decide exactly when a depth result arrives relative
// to image switches and exports. No real model, network or GPU is involved.
const queue = [];

function depthCanvas(tag, width, height) {
  return {
    __tag: 'depth-' + tag,
    width,
    height,
    getContext() {
      return {drawImage() {}};
    },
  };
}

export function armDepth(tag, width = 8, height = 6) {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  const controller = {
    tag,
    promise,
    resolve() {
      resolve({depth: {width, height, toCanvas: () => depthCanvas(tag, width, height)}});
    },
    reject(e) { reject(e); },
  };
  queue.push(controller);
  return controller;
}

export function pendingCount() {
  return queue.length;
}

export const env = {
  allowLocalModels: true,
  allowRemoteModels: false,
  localModelPath: './models/',
  backends: {onnx: {wasm: {wasmPaths: '', numThreads: 1, proxy: false}}},
};

export const pipeline = async () => async () => {
  const controller = queue.shift();
  if (!controller) throw new Error('depth-model-stub: no depth controller armed');
  return controller.promise;
};
