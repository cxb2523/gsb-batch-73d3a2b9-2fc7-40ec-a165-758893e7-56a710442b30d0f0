import { getBindProp, toCameCase } from './utils'
import { fetchAudioBuffer } from './fetch'
import { drawBarChart, drawTimeDomainBarChart } from './drawer'
import { createProcessors, processorsToProps, resetProcessors, setupProcessors } from './processor'
import { addOfflineTrack, isOfflineAudioContext } from './offline-registry'

import type { AudioAnyContext, AudioInput, AudioSource, BufferAudio, InternalAudio, MediaElementAudio, Processor, ProcessorPropType, ScheduledAudio } from './types'
import type { OfflineAudioTrack } from './offline-registry'

function resovleInput<T extends BaseAudioContext = AudioAnyContext>(value: AudioInput, userContext?: T) {
  const context = userContext ?? new AudioContext()

  if (typeof value === 'string') {
    const source = context.createBufferSource()
    return {
      context,
      source,
      src: value,
      load: async () => {
        source.buffer = await fetchAudioBuffer(value, context)
      },
      clone: () => {
        const buffer = source.buffer
        const clone = context.createBufferSource()
        clone.buffer = buffer
        return clone
      },
    }
  } else if (typeof AudioBuffer !== 'undefined' && value instanceof AudioBuffer) {
    const source = context.createBufferSource()
    source.buffer = value
    return {
      context,
      source,
      clone: () => {
        const buffer = source.buffer
        const clone = context.createBufferSource()
        clone.buffer = buffer
        return clone
      },
    }
  } else if (context instanceof AudioContext && value instanceof HTMLMediaElement) {
    return {
      context,
      source: context.createMediaElementSource(value),
      src: value.src,
    }
  } else {
    return {
      context,
      source: value as AudioSource,
    }
  }
}

function sourceHasData(source: AudioSource) {
  if (typeof AudioBufferSourceNode !== 'undefined' && source instanceof AudioBufferSourceNode) {
    return source.buffer !== null
  }
  return true
}

interface TrackState extends OfflineAudioTrack {
  /** Set when the caller invoked `start()`. */
  started: boolean
  /** Set when `start()` succeeded while the source already had data. */
  startedReady: boolean
  /** Recreate the source (keeping its buffer and parameters) and start it. */
  restart?(when: number): void
}

export function createAudio<T extends BaseAudioContext = AudioAnyContext>(value: string, context?: T): BufferAudio<T>
export function createAudio<T extends BaseAudioContext = AudioAnyContext>(value: AudioBuffer, context?: T): BufferAudio<T>
export function createAudio<T extends BaseAudioContext = AudioAnyContext>(value: HTMLMediaElement, context?: T): MediaElementAudio<T>
export function createAudio<T extends BaseAudioContext = AudioAnyContext>(value: AudioSource, context?: T): BufferAudio<T> | MediaElementAudio<T> | ScheduledAudio<T>
export function createAudio(value: AudioInput, context?: AudioAnyContext) {
  const { load, clone, ...attrs } = resovleInput(value, context)
  const initialSource = attrs.source

  // Properties assigned before the processor chain exists (for example a
  // `set()` that happens before an offline `load()` finishes, or any `set()`
  // issued before the audio is wired up) are buffered here and flushed as
  // soon as the chain is built. Each instance owns its own map, so parameters
  // never leak between instances sharing one context.
  const pendingProps = new Map<string, any>()
  let track: TrackState | undefined

  const internal: {
    src?: string
    load?: () => Promise<void>
    start?: (when?: number, offset?: number, duration?: number) => void
    reset?: () => void
    resetAndStart?: (when?: number, offset?: number, duration?: number) => void
  } & InternalAudio = {
    ...attrs,
    processors: [] as Processor[],
    props: new Map<string, ProcessorPropType>(),
    setup() {
      resetProcessors(this.processors)
      this.processors = createProcessors(this)
      this.props = processorsToProps(this.processors)
      setupProcessors(this.processors)
      if (pendingProps.size) {
        pendingProps.forEach((value, key) => {
          this.props.get(key)?.setter?.(value)
        })
        pendingProps.clear()
      }
    },
    reconnect() {
      resetProcessors(this.processors)
      setupProcessors(this.processors)
    },
    get(name?: string) {
      if (!name) {
        const props = {} as Record<string, any>
        this.props.forEach((prop, key) => {
          props[key] = this.get(key)
        })
        return props
      } else {
        return this.props.get(toCameCase(name))?.getter?.()
      }
    },
    set(name: string | Record<string, any>, value?: any) {
      if (typeof name === 'string') {
        const key = toCameCase(name)
        const prop = this.props.get(key)
        if (prop?.setter) {
          prop.setter(value)
        } else {
          // No processor chain yet: remember the value for `setup()`.
          pendingProps.set(key, value)
        }
      } else {
        for (const key in name) {
          this.set(key, name[key])
        }
      }
    },
    renderBarChart(canvas, color) {
      return drawBarChart(
        canvas,
        color,
        this.source instanceof MediaElementAudioSourceNode ? this.source.mediaElement.src : this.source as unknown as string,
        this.context,
      )
    },
    renderTimeDomainBarChart(canvas, color) {
      return drawTimeDomainBarChart(
        canvas,
        color,
        this.processors.find(v => v.name === 'analyser')!.node as any,
      )
    },
  }

  // A URL source is not ready until `load()` resolves; everything else has
  // data immediately.
  const initiallyReady = !load && sourceHasData(initialSource)

  if (load) {
    internal.load = async function () {
      // Keep the values already configured on this instance so a reload
      // never silently resets them.
      const currentProps = this.props.size ? this.get() : undefined
      const promise = (async () => {
        await load()
        // Build the chain after the buffer is available so every stored
        // property is applied to this instance's own nodes.
        this.setup()
        if (currentProps) this.set(currentProps)
      })()
      if (track) {
        track.loaded = true
        track.pending = promise
        promise.then(
          () => {
            track!.pending = null
            track!.ready = sourceHasData(internal.source)
          },
          (error) => {
            track!.pending = null
            track!.error = error
            track!.ready = false
          },
        )
      }
      return promise
    }
  }

  if (typeof (initialSource as any).start === 'function') {
    internal.start = function (when?: number, offset?: number, duration?: number) {
      try {
        (this.source as AudioBufferSourceNode).start(when, offset, duration)
        if (track) {
          track.started = true
          track.startedReady = track.startedReady || track.ready
        }
      } catch (error) {
        // A buffer source without data cannot be started yet. Remember the
        // intent and start it once loading completes, instead of failing the
        // whole export.
        if (!track || track.ready) throw error
        track.started = true
      }
    }
  }

  if (clone) {
    internal.reset = function () {
      const currentProps = this.props.size ? this.get() : undefined
      // `clone()` yields a fresh, unscheduled source, so neither flag carries
      // over from the old one.
      this.source = clone()
      if (track) {
        track.started = false
        track.startedReady = false
        track.ready = sourceHasData(this.source)
      }
      this.setup()
      if (currentProps) this.set(currentProps)
    }

    internal.resetAndStart = function (when?: number, offset?: number, duration?: number) {
      this.reset?.()
      this.start?.(when, offset, duration)
    }
  }

  if (isOfflineAudioContext(internal.context)) {
    track = {
      ready: initiallyReady,
      loaded: !load,
      started: false,
      startedReady: false,
      pending: null,
      error: null,
      prepare() {
        // A ready source the caller never started still belongs in the mix;
        // a source that was started before its data arrived is rebuilt now.
        if (!track!.ready) return
        try {
          if (!track!.started) {
            internal.start?.(0)
          } else if (!track!.startedReady) {
            internal.resetAndStart?.(0)
            track!.startedReady = track!.ready
          }
        } catch (error) {
          // The source may have been scheduled outside the wrapper (custom
          // AudioSource input) or already started; leave it to the caller.
        }
      },
      dispose() {
        resetProcessors(internal.processors)
        try {
          internal.source.disconnect?.()
        } catch (e) {
          // The node may already be released by the context.
        }
        internal.processors = []
        internal.props = new Map()
      },
    }
    addOfflineTrack(internal.context, track)
    // Sources backed by an AudioBuffer, media element or custom node already
    // have data, so wire their chain immediately. URL sources wait for
    // `load()`.
    if (!load) internal.setup()
  } else if (!load) {
    internal.setup()
  }

  return new Proxy(internal, {
    get(target: any, prop: string | symbol): any {
      return getBindProp(target, prop) ?? getBindProp(target.source, prop)
    },
    set(target: any, prop: string | symbol, value: any): boolean {
      if (prop in target) {
        (target as any)[prop] = value
      } else {
        (target.source as any)[prop] = value
      }
      return true
    },
  }) as any
}
