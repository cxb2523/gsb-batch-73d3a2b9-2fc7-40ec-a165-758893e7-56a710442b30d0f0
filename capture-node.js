/*
 * capture-node.js
 *
 * AudioWorklet processor for the WABPS microphone spectrum page.
 *
 * It accumulates mono samples into chunks of `analysisWindowSize` and posts
 * every completed chunk to the main thread as a *transferable* ArrayBuffer.
 *
 * Lifecycle / parameter notes:
 *  - One CaptureNode is created per acquisition session (see index.html), so
 *    a node never outlives the window size it was built with.
 *  - The window size is supplied both through `processorOptions` (used while
 *    the processor is constructed) and through the `analysisWindowSize`
 *    AudioParam (re-read on every render quantum). If the parameter ever
 *    changes on a live node the accumulation buffer is rebuilt instead of
 *    reusing a stale one.
 *  - Transferable chunks (instead of a SharedArrayBuffer) keep the pipeline
 *    working on plain http(s) pages that are not cross-origin isolated and
 *    give the main thread an immutable snapshot per column.
 */

class CaptureNode extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'analysisWindowSize',
        defaultValue: 4096,
        minValue: 1,
        maxValue: 32768,
      },
    ];
  }

  constructor(options) {
    super();

    const processorOptions = (options && options.processorOptions) || {};
    const initialSize = Number(processorOptions.analysisWindowSize);
    this.windowSize = Number.isFinite(initialSize) && initialSize > 0
      ? Math.floor(initialSize)
      : 4096;

    // Accumulation buffer reused across render quanta (never posted directly).
    this.accumulator = new Float32Array(this.windowSize);
    this.sampleIndex = 0;
  }

  process(inputs, outputs, parameters) {
    try {
      const paramArray = parameters && parameters.analysisWindowSize;
      const paramSize = paramArray && paramArray.length > 0 ? Number(paramArray[0]) : this.windowSize;
      const size = Number.isFinite(paramSize) && paramSize > 0 ? Math.floor(paramSize) : this.windowSize;

      // The analysis window changed on a live node: rebuild the accumulator
      // so no old-sized buffer is ever reused.
      if (size !== this.windowSize) {
        this.windowSize = size;
        this.accumulator = new Float32Array(size);
        this.sampleIndex = 0;
      }

      const inputChannel = inputs && inputs[0] && inputs[0].length > 0 ? inputs[0][0] : null;
      if (!inputChannel || inputChannel.length === 0) {
        return true; // nothing to do this quantum; keep the processor alive
      }

      for (let i = 0; i < inputChannel.length; i += 1) {
        this.accumulator[this.sampleIndex] = inputChannel[i];
        this.sampleIndex += 1;

        if (this.sampleIndex >= this.windowSize) {
          // Hand the main thread a private, detached copy of the completed
          // window. `accumulator` is immediately reused for the next chunk.
          const payload = new ArrayBuffer(this.windowSize * Float32Array.BYTES_PER_ELEMENT);
          const payloadView = new Float32Array(payload);
          payloadView.set(this.accumulator);

          this.port.postMessage(
            {
              type: 'capture-chunk',
              windowSize: this.windowSize,
              samples: payload,
            },
            [payload],
          );

          this.sampleIndex = 0;
        }
      }
    } catch (error) {
      // A failing quantum must not silently kill the processor node.
      try {
        this.port.postMessage({
          type: 'capture-error',
          message: error && error.message ? String(error.message) : String(error),
        });
      } catch (_) {
        /* port may already be closed */
      }
    }

    // Keep the processor registered in the audio graph.
    return true;
  }
}

registerProcessor('capture-node', CaptureNode);
