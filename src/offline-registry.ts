export interface OfflineAudioTrack {
  /** Whether the source currently holds data that can be rendered. */
  ready: boolean
  /** Whether `load()` has been called (or is implied) for this source. */
  loaded: boolean
  /** Whether `start()` has been called by the user. */
  started: boolean
  /** In-flight `load()` promise, if any. */
  pending: Promise<void> | null
  /** Error thrown while loading the source. */
  error: unknown
  /** Start a ready source that was never started, so it contributes to the mix. */
  prepare(): void
  /** Disconnect processors and release the nodes of this instance. */
  dispose(): void
}

const tracksByContext = new WeakMap<OfflineAudioContext, Set<OfflineAudioTrack>>()
const renderedBlobs = new WeakMap<OfflineAudioContext, Blob>()
const renderingPromises = new WeakMap<OfflineAudioContext, Promise<Blob>>()

export function isOfflineAudioContext(context: unknown): context is OfflineAudioContext {
  return typeof OfflineAudioContext !== 'undefined'
    && context instanceof OfflineAudioContext
}

export function addOfflineTrack(context: OfflineAudioContext, track: OfflineAudioTrack): void {
  let tracks = tracksByContext.get(context)
  if (!tracks) {
    tracks = new Set()
    tracksByContext.set(context, tracks)
  }
  tracks.add(track)
}

export function getOfflineTracks(context: OfflineAudioContext): Set<OfflineAudioTrack> {
  return tracksByContext.get(context) ?? new Set()
}

export function clearOfflineTracks(context: OfflineAudioContext): void {
  tracksByContext.delete(context)
}

export function getRenderedBlob(context: OfflineAudioContext): Blob | undefined {
  return renderedBlobs.get(context)
}

export function setRenderedBlob(context: OfflineAudioContext, blob: Blob): void {
  renderedBlobs.set(context, blob)
}

export function getRenderingPromise(context: OfflineAudioContext): Promise<Blob> | undefined {
  return renderingPromises.get(context)
}

export function setRenderingPromise(context: OfflineAudioContext, promise: Promise<Blob>): void {
  renderingPromises.set(context, promise)
}

export function clearRenderingPromise(context: OfflineAudioContext): void {
  renderingPromises.delete(context)
}
