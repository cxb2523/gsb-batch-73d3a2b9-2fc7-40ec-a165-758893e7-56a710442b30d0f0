import React from 'react'
import ReactDOM from 'react-dom'
import { act } from 'react-dom/test-utils'
import Player from '../../src/components/Player/Player'
import { VideoContext } from '../../src/contexts/VideoContext'
import { VideoStateContext } from '../../src/contexts/VideoStateContext'
import { Source } from '../../src/types'
import { FakeVideo } from './fake-video'

interface RenderOptions {
  sources: Source[]
  currentQuality: string
  playing?: boolean
  onStateChange?: (state: Record<string, unknown>) => void
}

interface Harness {
  video: FakeVideo
  element: HTMLVideoElement
  setCurrentQuality: (quality: string) => void
  setSources: (sources: Source[]) => void
  /** Records every `seeking` value the Player asked the context to store. */
  seekingUpdates: (boolean | undefined)[]
  unmount: () => void
}

const MP4_SOURCES: Source[] = [
  { file: 'video-1080.mp4', label: '1080p' },
  { file: 'video-720.mp4', label: '720p' },
  { file: 'video-360.mp4', label: '360p' },
]

/**
 * Mounts the Player with just enough context to render a plain `<video>` and
 * expose the state setters used by the quality-switch path.
 */
export function renderPlayer(options: RenderOptions): Harness {
  const container = document.createElement('div')
  document.body.appendChild(container)

  const seekingUpdates: (boolean | undefined)[] = []

  let state = {
    subtitles: [],
    qualities: options.sources
      .filter((source) => source.label)
      .map((source) => source.label as string),
    currentQuality: options.currentQuality,
    currentSubtitle: null as string | null,
    currentAudio: null as string | null,
    audios: [],
    isSubtitleDisabled: false,
  }

  let sources = options.sources

  const listeners = new Set<() => void>()
  const notify = () => act(() => listeners.forEach((listener) => listener()))
  const setVideoState = (partial: Record<string, unknown>) => {
    if ('seeking' in partial) {
      seekingUpdates.push(partial.seeking as boolean | undefined)
    }
  }

  let videoElement: HTMLVideoElement | null = null

  const App = () => {
    const [, forceUpdate] = React.useReducer((n: number) => n + 1, 0)

    React.useEffect(() => {
      listeners.add(forceUpdate)

      return () => {
        listeners.delete(forceUpdate)
      }
    }, [])

    return React.createElement(
      VideoContext.Provider,
      { value: { videoEl: videoElement, videoState: {} as any, setVideoState } },
      React.createElement(
        VideoStateContext.Provider,
        {
          value: {
            state: state as any,
            setState: (fn: any) => {
              const next = fn(state)
              state = { ...state, ...next }
              options.onStateChange?.(state)
              notify()
            },
          },
        },
        React.createElement(Player, { sources }),
      ),
    )
  }

  act(() => {
    ReactDOM.render(React.createElement(App), container)
  })

  const element = container.querySelector('video') as HTMLVideoElement
  videoElement = element

  const video = new FakeVideo(element, { playing: options.playing })

  return {
    video,
    element,
    seekingUpdates,
    setCurrentQuality: (quality: string) => {
      state = { ...state, currentQuality: quality }
      notify()
    },
    setSources: (nextSources: Source[]) => {
      sources = nextSources
      notify()
    },
    unmount: () => {
      act(() => {
        ReactDOM.unmountComponentAtNode(container)
      })
      container.remove()
    },
  }
}

export { MP4_SOURCES }
