import { defineProcessor } from '../processor'
import { getSourceDuration, getSourcePlaybackRate } from '../source'

function getTimelineEnd(context: BaseAudioContext, source: any) {
  // In an offline context the render window is the timeline that matters;
  // using the decoded buffer duration (often much longer than the requested
  // export) would push the fade-out outside the rendered output.
  if (typeof OfflineAudioContext !== 'undefined' && context instanceof OfflineAudioContext) {
    return (context as any).duration ?? context.length / context.sampleRate
  }
  return getSourceDuration(source) / (getSourcePlaybackRate(source) || 1)
}

export const Volume = defineProcessor(({ context, source }) => {
  const node = context.createGain()
  // Minimum non-zero gain used as the exponential ramp start/end.
  const EPSILON = 0.01

  return {
    name: 'volume',
    node,
    props: {
      db: {
        value: 1,
        getter() {
          return this.value
        },
        setter(value: number) {
          this.value = value = Number(value)
          node.gain.value = Math.pow(10, value / 20)
        },
      },
      fadeIn: {
        value: 0 as number | { at: number; duration: number },
        getter() {
          return this.value
        },
        setter(value: number | { at: number; duration: number }) {
          this.value = value
          const { at, duration } = typeof value === 'object'
            ? value
            : {
                at: context.currentTime,
                duration: Number(value),
              }
          const target = Math.max(node.gain.value, EPSILON)
          if (!(duration > 0) || !(at + duration > at)) return
          node.gain.setValueAtTime(EPSILON, at)
          node.gain.exponentialRampToValueAtTime(target, at + duration)
        },
      },
      fadeOut: {
        value: 0 as number | { at: number; duration: number },
        getter() {
          return this.value
        },
        setter(value: number | { at: number; duration: number }) {
          this.value = value
          const { at, duration } = typeof value === 'object'
            ? value
            : {
                at: getTimelineEnd(context, source) - Number(value),
                duration: Number(value),
              }
          const start = Math.max(at, 0)
          const end = at + duration
          if (!(duration > 0) || !(end > start)) return
          node.gain.setValueAtTime(Math.max(node.gain.value, EPSILON), start)
          node.gain.exponentialRampToValueAtTime(EPSILON, end)
        },
      },
    },
  }
})
