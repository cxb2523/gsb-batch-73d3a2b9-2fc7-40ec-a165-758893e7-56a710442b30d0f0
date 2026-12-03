import {midiToHz} from "../common.js"
import {LimiterWorklet} from "../limiter/worklet.js"
import {StereoMeterWorklet} from "../meter/worklet.js"
import {Fragmentation, Sequencer} from "../sequencing.js"
import {Collision, CollisionPair, PulsateSolver} from "./math.js"

const radiusToNote = ((): (radius: number) => number => {
    const notes = new Uint32Array([0, 2, 5, 7, 9])
    const minRadius: number = 1.0
    const maxRadius: number = 160.0
    return (radius: number): number => {
        if (radius < minRadius) {
            radius = minRadius
        }
        if (radius > maxRadius) {
            radius = maxRadius
        }
        const norm = (radius - minRadius) / (maxRadius - minRadius)
        const index = Math.floor(36.0 - 36.0 * norm)
        let o = Math.floor(index / 5)
        if (o < 4) {
            o = 4
        }
        return o * 12 + notes[(index % 5)]
    }
})()

const echo = (context: AudioContext, input: AudioNode, output: AudioNode, delayTime: number, feedback: number, wetLevel: number): void => {
    const delay = context.createDelay()
    delay.delayTime.value = delayTime
    const feedbackGain = context.createGain()
    feedbackGain.gain.value = feedback
    const wetGain = context.createGain()
    wetGain.gain.value = wetLevel
    input.connect(delay).connect(feedbackGain).connect(delay)
    feedbackGain.connect(wetGain).connect(output)
}

interface ScheduledVoice {
    readonly startTime: number
    readonly stopTime: number
    readonly oscillators: OscillatorNode[]
    readonly envelope: GainNode
}

export class PulsateSound {
    private readonly sequencer: Sequencer
    private readonly meterWorklet: StereoMeterWorklet
    private readonly fragmentation: Fragmentation
    private readonly masterGain: GainNode
    private playing: boolean = false

    /**
     * Collision voices that have been scheduled on the audio clock. Voices whose
     * start time still lies in the future have not sounded yet and can be revoked
     * when playback is paused or the canvas is cleared.
     */
    private readonly voices: ScheduledVoice[] = []

    constructor(private readonly context: AudioContext,
                private readonly solver: PulsateSolver,
                buffer: AudioBuffer) {
        this.sequencer = new Sequencer(context)
        this.meterWorklet = new StereoMeterWorklet(context)

        this.masterGain = context.createGain()
        this.masterGain.gain.value = 0.3
        const convolverNode = context.createConvolver()
        convolverNode.buffer = buffer
        const limiterWorklet = new LimiterWorklet(context)
        this.masterGain.connect(limiterWorklet)
        convolverNode.connect(limiterWorklet)
        echo(context, this.masterGain, convolverNode, 0.5, 0.7, 0.4)
        limiterWorklet.connect(this.meterWorklet).connect(context.destination)

        this.fragmentation = new Fragmentation()
        const stepTime = 1.0 / 256.0
        this.fragmentation.scale.set(stepTime)
        this.fragmentation.pulse.addObserver(() => {
            // Pausing clears the sequencer interval, so this observer can no longer
            // fire while paused. The guard makes the play/pause state chain explicit
            // and guarantees no solver run or oscillator scheduling happens after pause.
            if (!this.playing) {
                return
            }
            solver.run(stepTime, (collision: Collision) => {
                if (collision instanceof CollisionPair) {
                    // Never derive oscillator times from toSeconds() while suspended:
                    // the resulting absolute time point would belong to a stale schedule.
                    if (!this.playing) {
                        return
                    }
                    this.scheduleCollisionVoice(collision)
                }
            })
        })
        this.sequencer.moving.addObserver(() => {
            if (this.playing) {
                this.fragmentation.divide(this.sequencer)
            }
        })
    }

    private scheduleCollisionVoice(collision: CollisionPair): void {
        const startTime = this.sequencer.toSeconds(this.fragmentation.pulsePosition + collision.time)
        const stopTime = startTime + 0.100
        const envelope = this.context.createGain()
        envelope.gain.value = 1.0
        envelope.gain.linearRampToValueAtTime(0.0, stopTime)
        envelope.connect(this.masterGain)

        const fA = midiToHz(radiusToNote(collision.circleA.radius), 440.0)
        const fB = midiToHz(radiusToNote(collision.circleB.radius), 440.0)
        const oscA = this.context.createOscillator()
        oscA.frequency.value = fA
        const oscB = this.context.createOscillator()
        oscB.frequency.value = fB
        oscA.connect(envelope)
        oscB.connect(envelope)

        const voice: ScheduledVoice = {
            startTime,
            stopTime,
            oscillators: [oscA, oscB],
            envelope
        }
        // Self-removal once the voice has fully played out.
        oscA.onended = () => this.disposeVoice(voice)
        oscA.start(startTime)
        oscA.stop(stopTime)
        oscB.start(startTime)
        oscB.stop(stopTime)
        this.voices.push(voice)
    }

    private disposeVoice(voice: ScheduledVoice): void {
        const index = this.voices.indexOf(voice)
        if (-1 < index) {
            this.voices.splice(index, 1)
        }
        voice.oscillators.forEach(osc => {
            try {
                osc.disconnect()
            } catch (ignored) {
            }
        })
        try {
            voice.envelope.disconnect()
        } catch (ignored) {
        }
    }

    /**
     * Revokes every voice that has been queued but has not started sounding yet.
     * Stopping an oscillator before its scheduled start time prevents it from
     * ever producing a sound; already audible voices are left to ring out.
     */
    cancelPendingVoices(): void {
        const now = this.context.currentTime
        for (let i = this.voices.length - 1; i >= 0; --i) {
            const voice = this.voices[i]
            if (voice.startTime <= now) {
                continue
            }
            voice.oscillators.forEach(osc => {
                osc.onended = null
                try {
                    osc.stop()
                } catch (ignored) {
                }
            })
            this.disposeVoice(voice)
        }
    }

    get domElement(): HTMLElement {
        return this.meterWorklet.domElement;
    }

    get isPlaying(): boolean {
        return this.playing
    }

    start(): void {
        if (this.playing) {
            return
        }
        this.playing = true
        // Sequencer and Fragmentation resume together: the sequencer keeps its
        // absoluteTime while the fragmentation re-derives its pulse index from the
        // resumed block positions, so no pulse is skipped or emitted twice.
        this.sequencer.start()
    }

    pause(): void {
        if (!this.playing) {
            return
        }
        this.playing = false
        // Stop the scheduler first: absoluteTime freezes and `moving` goes silent,
        // which in turn freezes Fragmentation and the collision solver callbacks.
        this.sequencer.pause()
        // Then revoke collisions that were already queued for future audio time.
        this.cancelPendingVoices()
    }

    resume(): void {
        this.start()
    }

    togglePlayback(): void {
        if (this.playing) {
            this.pause()
        } else {
            this.resume()
        }
    }

    /**
     * Clears the simulated circles and revokes every collision sound that is still
     * queued, so events derived from removed circles can never reach the speakers.
     */
    clear(): void {
        this.solver.clear()
        this.cancelPendingVoices()
    }
}
