// ported from https://github.com/Ircam-RnD/biquad-filter
//
// 两种工作模式：
//  1) 单频带模式（旧协议，保持完全兼容）：
//     主线程 postMessage({ coeffs: [gain, b1,b2,a1,a2, ...], cascades })
//     -> 更新系数、重置滤波器记忆，并回发 true 作为就绪握手。
//  2) 频带组序列模式（分段离线渲染复用同一个节点）：
//     主线程在一次会话中只创建一个 AudioWorkletNode，然后 postMessage
//     { type: 'bank', cascades, windowSize, segmentLength, bands: [coeffsData, ...] }
//     -> processor 按 sample 计数把整段音频分成与频带等长的若干段，
//        每段开始时切换到下一组系数并把全部滤波器记忆清零
//        （与旧实现“每个频带一个全新 OfflineAudioContext/节点、零记忆起振”等价）；
//     -> 每个频带处理完后回传 { type:'band-result', band, means }
//        （means 为每个 analysis_window_size 样本窗口的平均绝对幅度），
//        全部频带完成后回传 { type:'bank-done' }。

class BiquadNode extends AudioWorkletProcessor {
    constructor() {
      super()

      this.coefficients = []
      this.cascades = 1
      this.memories = [{
        xi1: 0,
        xi2: 0,
        yi1: 0,
        yi2: 0
      }]

      this.gn = 0

      // bank sequencing state
      this.bank = null
      this.bankCascades = 1
      this.bankIndex = 0
      this.segmentLength = 0
      this.segmentSamples = 0
      this.windowSize = 256
      this.windowSum = 0
      this.windowCount = 0
      this.windowIndex = 0
      this.bandMeans = null
      this.bankFinished = false

      this.port.onmessage = (e) => {
        const data = e.data

        if (data && data.type === 'bank') {
          this.startBank(data)
          return
        }

        // legacy single-band protocol
        this.applyCoefficients(data)
        this.port.postMessage(true)
      }
    }

    // Parse the [gain, b1, b2, a1, a2, ...] payload and rebuild a zeroed
    // filter memory state. This is the "update coefficients + reset memory"
    // step used both by the legacy handshake and by every bank segment.
    applyCoefficients(data) {
      this.cascades = data.cascades
      this.coefficients = []
      this.coefficients.g = data.coeffs[0]

      for (let i = 0; i < this.cascades; i += 1) {
        this.coefficients[i] = {
            b1: data.coeffs[1 + i * 4],
            b2: data.coeffs[2 + i * 4],
            a1: data.coeffs[3 + i * 4],
            a2: data.coeffs[4 + i * 4]
        }
      }

      this.resetMemories()
    }

    resetMemories() {
      this.memories = [{
        xi1: 0,
        xi2: 0,
        yi1: 0,
        yi2: 0
      }]

      for (let i = 1; i < this.cascades; i += 1) {
        this.memories[i] = {
            yi1: 0,
            yi2: 0
        }
      }
    }

    startBank(data) {
      this.bank = data.bands
      this.bankCascades = data.cascades || 1
      this.windowSize = data.windowSize || 256
      this.segmentLength = data.segmentLength
      this.bankIndex = 0
      this.bankFinished = false
      this.beginBand(0)
      this.port.postMessage({ type: 'ready' })
    }

    // Switch to band `index`: only replace coefficients and reset memory,
    // exactly like a fresh per-band node would start.
    beginBand(index) {
      const coeffsData = this.bank[index]
      this.applyCoefficients({ coeffs: coeffsData, cascades: this.bankCascades })

      this.segmentSamples = 0
      this.windowSum = 0
      this.windowCount = 0
      this.windowIndex = 0

      const windowCount = Math.floor(this.segmentLength / this.windowSize)
      this.bandMeans = new Float32Array(windowCount)
    }

    process(inputs, outputs, parameters) {
      const input = inputs[0]
      const output = outputs[0]

      const inputBuffer = input && input[0]
      const outputBuffer = output && output[0]

      if (!inputBuffer || !outputBuffer) {
        return true
      }

      if (this.bank || this.bankFinished) {
        return this.processBank(inputBuffer, outputBuffer)
      }

      return this.processLegacy(inputBuffer, outputBuffer)
    }

    // Original per-sample biquad cascade DSP, unchanged.
    processLegacy(inputBuffer, outputBuffer) {
      let x;
      let y = [];
      let b0, b1, b2, a1, a2;
      let xi1, xi2, yi1, yi2, y1i1, y1i2;

      for (let i = 0; i < inputBuffer.length; i++) {
        x = inputBuffer[i];
        // Save coefficients in local variables
        b1 = this.coefficients[0].b1;
        b2 = this.coefficients[0].b2;
        a1 = this.coefficients[0].a1;
        a2 = this.coefficients[0].a2;
        // Save memories in local variables
        xi1 = this.memories[0].xi1;
        xi2 = this.memories[0].xi2;
        yi1 = this.memories[0].yi1;
        yi2 = this.memories[0].yi2;

        // Formula: y[n] = x[n] + b1*x[n-1] + b2*x[n-2] - a1*y[n-1] - a2*y[n-2]
        // First biquad
        y[0] = x + b1 * xi1 + b2 * xi2 - a1 * yi1 - a2 * yi2;

        for (let e = 1; e < this.cascades; e++) {
          // Save coefficients in local variables
          b1 = this.coefficients[e].b1;
          b2 = this.coefficients[e].b2;
          a1 = this.coefficients[e].a1;
          a2 = this.coefficients[e].a2;
          // Save memories in local variables
          y1i1 = this.memories[e - 1].yi1;
          y1i2 = this.memories[e - 1].yi2;
          yi1 = this.memories[e].yi1;
          yi2 = this.memories[e].yi2;

          y[e] = y[e - 1] + b1 * y1i1 + b2 * y1i2 - a1 * yi1 - a2 * yi2;
        }

        // Write the output
        outputBuffer[i] = y[this.cascades - 1] * this.coefficients.g;

        // Update the memories
        this.memories[0].xi2 = this.memories[0].xi1;
        this.memories[0].xi1 = x;

        for (let p = 0; p < this.cascades; p++) {
          this.memories[p].yi2 = this.memories[p].yi1;
          this.memories[p].yi1 = y[p];
        }
      }

      return true
    }

    // Sequenced bank rendering: identical DSP per segment, with a clean
    // memory reset at every band boundary and window-mean analysis streaming
    // back to the main thread.
    processBank(inputBuffer, outputBuffer) {
      let x;
      let y = [];
      let b1, b2, a1, a2;
      let xi1, xi2, yi1, yi2, y1i1, y1i2;
      const windowSize = this.windowSize

      for (let i = 0; i < inputBuffer.length; i++) {
        if (this.bankFinished) {
          outputBuffer[i] = 0
          continue
        }

        x = inputBuffer[i];
        b1 = this.coefficients[0].b1;
        b2 = this.coefficients[0].b2;
        a1 = this.coefficients[0].a1;
        a2 = this.coefficients[0].a2;
        xi1 = this.memories[0].xi1;
        xi2 = this.memories[0].xi2;
        yi1 = this.memories[0].yi1;
        yi2 = this.memories[0].yi2;

        y[0] = x + b1 * xi1 + b2 * xi2 - a1 * yi1 - a2 * yi2;

        for (let e = 1; e < this.cascades; e++) {
          b1 = this.coefficients[e].b1;
          b2 = this.coefficients[e].b2;
          a1 = this.coefficients[e].a1;
          a2 = this.coefficients[e].a2;
          y1i1 = this.memories[e - 1].yi1;
          y1i2 = this.memories[e - 1].yi2;
          yi1 = this.memories[e].yi1;
          yi2 = this.memories[e].yi2;

          y[e] = y[e - 1] + b1 * y1i1 + b2 * y1i2 - a1 * yi1 - a2 * yi2;
        }

        const outSample = y[this.cascades - 1] * this.coefficients.g
        outputBuffer[i] = outSample;

        // Update the memories (same as the legacy processor)
        this.memories[0].xi2 = this.memories[0].xi1;
        this.memories[0].xi1 = x;

        for (let p = 0; p < this.cascades; p++) {
          this.memories[p].yi2 = this.memories[p].yi1;
          this.memories[p].yi1 = y[p];
        }

        // 256-sample window mean of |output|, matching the main-thread
        // analysis loop of the original page.
        this.windowSum += Math.abs(outSample)
        this.windowCount += 1
        if (this.windowCount >= windowSize) {
          if (this.windowIndex < this.bandMeans.length) {
            this.bandMeans[this.windowIndex] = this.windowSum / this.windowCount
          }
          this.windowIndex += 1
          this.windowSum = 0
          this.windowCount = 0
        }

        // Segment boundary: exactly one full audio buffer per band.
        this.segmentSamples += 1
        if (this.segmentSamples >= this.segmentLength) {
          const finishedBand = this.bankIndex
          const means = this.bandMeans
          this.port.postMessage({ type: 'band-result', band: finishedBand, means })

          this.bankIndex += 1
          if (this.bankIndex >= this.bank.length) {
            this.bankFinished = true
            this.bank = null
            this.port.postMessage({ type: 'bank-done' })
          } else {
            this.beginBand(this.bankIndex)
          }
        }
      }

      return true
    }
  }

  registerProcessor('biquad-node', BiquadNode)
