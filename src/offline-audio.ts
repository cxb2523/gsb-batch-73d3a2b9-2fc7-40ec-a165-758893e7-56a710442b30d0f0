import { audioBufferToWavBlob } from './wav'
import { clearOfflineTracks, clearRenderingPromise, getOfflineTracks, getRenderedBlob, getRenderingPromise, isOfflineAudioContext, setRenderedBlob, setRenderingPromise } from './offline-registry'

import type { OfflineAudioTrack } from './offline-registry'

export function createOfflineAudioContext(duration: number, numberOfChannels = 2, sampleRate = 44100) {
  return new OfflineAudioContext({
    length: (sampleRate * duration),
    numberOfChannels,
    sampleRate,
  })
}

async function waitForTrack(track: OfflineAudioTrack): Promise<void> {
  if (track.error) {
    throw new Error(`Offline audio source failed to load: ${ track.error }`)
  }

  if (!track.loaded && !track.ready) {
    throw new Error(
      'Offline audio source has not been loaded. Call `load()` on every audio created with this context before exporting.',
    )
  }

  if (track.pending) await track.pending

  if (track.error) {
    throw new Error(`Offline audio source failed to load: ${ track.error }`)
  }

  if (!track.ready) {
    throw new Error('Offline audio source is not ready after loading.')
  }

  // Make sure a ready source actually contributes to the mix.
  track.prepare()
}

/**
 * Export the mixed result of an offline context as a WAV blob.
 *
 * - Every audio created against the context is awaited before rendering, so a
 *   not-yet-loaded source can never silently render as an empty segment; an
 *   instance that was never loaded throws an explicit error instead.
 * - The WAV header uses the rendered channel count, so a mono rendering stays
 *   mono (see `audioBufferToWavBlob`).
 * - Rendering is cached per context: a second call returns the same blob
 *   rather than throwing because the context is already rendered.
 * - Temporary nodes and the offline context resources are released afterwards.
 */
export async function exportOfflineAudio(context: OfflineAudioContext): Promise<Blob> {
  if (!isOfflineAudioContext(context)) {
    throw new TypeError('exportOfflineAudio expects an OfflineAudioContext')
  }

  const rendered = getRenderedBlob(context)
  if (rendered) return rendered

  const rendering = getRenderingPromise(context)
  if (rendering) return rendering

  const promise = (async () => {
    const tracks = [...getOfflineTracks(context)]
    await Promise.all(tracks.map(track => waitForTrack(track)))

    const buffer = await context.startRendering()
    const blob = audioBufferToWavBlob(buffer)
    setRenderedBlob(context, blob)

    // Release temporary processors/nodes and the offline context resources.
    tracks.forEach(track => track.dispose())
    clearOfflineTracks(context)
    // Browsers close the offline context once rendering finishes; only close
    // it explicitly if it is still alive, and never let a rejection escape.
    if (context.state !== 'closed') {
      Promise.resolve((context as any).close?.()).catch(() => {})
    }
    return blob
  })()

  setRenderingPromise(context, promise)
  try {
    return await promise
  } finally {
    clearRenderingPromise(context)
  }
}

export async function downloadOfflineAudio(context: OfflineAudioContext, filename = 'audio'): Promise<void> {
  const blob = await exportOfflineAudio(context)
  const a = document.createElement('a')
  a.style.display = 'none'
  a.href = URL.createObjectURL(blob)
  a.download = `${ filename }.${ blob.type.split('/')[1] }`
  a.click()
}
