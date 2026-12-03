export function audioBufferToWavBlob(buffer: AudioBuffer) {
  return new Blob([
    writeWavHeaders(buffer),
  ], { type: 'audio/wav' })
}

/**
 * Interleave every channel of the rendered buffer. The channel count of the
 * produced WAV is the real channel count of the audio, so a mono rendering
 * stays mono instead of being duplicated into stereo.
 */
function writeWavHeaders(buffer: AudioBuffer): DataView {
  const numberOfChannels = buffer.numberOfChannels
  const sampleRate = buffer.sampleRate
  const numberOfFrames = buffer.length
  const bytesPerSample = 2
  const blockAlign = numberOfChannels * bytesPerSample
  const dataSize = numberOfFrames * blockAlign
  const arrayBuffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(arrayBuffer)

  writeString(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(view, 8, 'WAVE')
  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, numberOfChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bytesPerSample * 8, true)
  writeString(view, 36, 'data')
  view.setUint32(40, dataSize, true)

  const channels: Float32Array[] = []
  for (let channel = 0; channel < numberOfChannels; channel++) {
    channels.push(buffer.getChannelData(channel))
  }

  let offset = 44
  for (let frame = 0; frame < numberOfFrames; frame++) {
    for (let channel = 0; channel < numberOfChannels; channel++) {
      const sample = Math.max(-1, Math.min(1, channels[channel][frame]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true)
      offset += bytesPerSample
    }
  }

  return view
}

function writeString(dataview: DataView, offset: number, header: string): void {
  for (let i = 0; i < header.length; i++) {
    dataview.setUint8(offset + i, header.charCodeAt(i))
  }
}
