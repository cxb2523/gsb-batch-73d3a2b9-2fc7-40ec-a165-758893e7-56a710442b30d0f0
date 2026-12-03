import { midiToHz } from "../common.js";
import { LimiterWorklet } from "../limiter/worklet.js";
import { StereoMeterWorklet } from "../meter/worklet.js";
import { Fragmentation, Sequencer } from "../sequencing.js";
import { CollisionPair } from "./math.js";
const radiusToNote = (() => {
    const notes = new Uint32Array([0, 2, 5, 7, 9]);
    const minRadius = 1.0;
    const maxRadius = 160.0;
    return (radius) => {
        if (radius < minRadius) {
            radius = minRadius;
        }
        if (radius > maxRadius) {
            radius = maxRadius;
        }
        const norm = (radius - minRadius) / (maxRadius - minRadius);
        const index = Math.floor(36.0 - 36.0 * norm);
        let o = Math.floor(index / 5);
        if (o < 4) {
            o = 4;
        }
        return o * 12 + notes[(index % 5)];
    };
})();
const echo = (context, input, output, delayTime, feedback, wetLevel) => {
    const delay = context.createDelay();
    delay.delayTime.value = delayTime;
    const feedbackGain = context.createGain();
    feedbackGain.gain.value = feedback;
    const wetGain = context.createGain();
    wetGain.gain.value = wetLevel;
    input.connect(delay).connect(feedbackGain).connect(delay);
    feedbackGain.connect(wetGain).connect(output);
};
export class PulsateSound {
    constructor(context, solver, buffer) {
        this.context = context;
        this.solver = solver;
        this.playing = false;
        this.voices = [];
        this.sequencer = new Sequencer(context);
        this.meterWorklet = new StereoMeterWorklet(context);
        this.masterGain = context.createGain();
        this.masterGain.gain.value = 0.3;
        const convolverNode = context.createConvolver();
        convolverNode.buffer = buffer;
        const limiterWorklet = new LimiterWorklet(context);
        this.masterGain.connect(limiterWorklet);
        convolverNode.connect(limiterWorklet);
        echo(context, this.masterGain, convolverNode, 0.5, 0.7, 0.4);
        limiterWorklet.connect(this.meterWorklet).connect(context.destination);
        this.fragmentation = new Fragmentation();
        const stepTime = 1.0 / 256.0;
        this.fragmentation.scale.set(stepTime);
        this.fragmentation.pulse.addObserver(() => {
            if (!this.playing) {
                return;
            }
            solver.run(stepTime, (collision) => {
                if (collision instanceof CollisionPair) {
                    if (!this.playing) {
                        return;
                    }
                    this.scheduleCollisionVoice(collision);
                }
            });
        });
        this.sequencer.moving.addObserver(() => {
            if (this.playing) {
                this.fragmentation.divide(this.sequencer);
            }
        });
    }
    scheduleCollisionVoice(collision) {
        const startTime = this.sequencer.toSeconds(this.fragmentation.pulsePosition + collision.time);
        const stopTime = startTime + 0.100;
        const envelope = this.context.createGain();
        envelope.gain.value = 1.0;
        envelope.gain.linearRampToValueAtTime(0.0, stopTime);
        envelope.connect(this.masterGain);
        const fA = midiToHz(radiusToNote(collision.circleA.radius), 440.0);
        const fB = midiToHz(radiusToNote(collision.circleB.radius), 440.0);
        const oscA = this.context.createOscillator();
        oscA.frequency.value = fA;
        const oscB = this.context.createOscillator();
        oscB.frequency.value = fB;
        oscA.connect(envelope);
        oscB.connect(envelope);
        const voice = {
            startTime,
            stopTime,
            oscillators: [oscA, oscB],
            envelope
        };
        oscA.onended = () => this.disposeVoice(voice);
        oscA.start(startTime);
        oscA.stop(stopTime);
        oscB.start(startTime);
        oscB.stop(stopTime);
        this.voices.push(voice);
    }
    disposeVoice(voice) {
        const index = this.voices.indexOf(voice);
        if (-1 < index) {
            this.voices.splice(index, 1);
        }
        voice.oscillators.forEach(osc => {
            try {
                osc.disconnect();
            }
            catch (ignored) {
            }
        });
        try {
            voice.envelope.disconnect();
        }
        catch (ignored) {
        }
    }
    cancelPendingVoices() {
        const now = this.context.currentTime;
        for (let i = this.voices.length - 1; i >= 0; --i) {
            const voice = this.voices[i];
            if (voice.startTime <= now) {
                continue;
            }
            voice.oscillators.forEach(osc => {
                osc.onended = null;
                try {
                    osc.stop();
                }
                catch (ignored) {
                }
            });
            this.disposeVoice(voice);
        }
    }
    get domElement() {
        return this.meterWorklet.domElement;
    }
    get isPlaying() {
        return this.playing;
    }
    start() {
        if (this.playing) {
            return;
        }
        this.playing = true;
        this.sequencer.start();
    }
    pause() {
        if (!this.playing) {
            return;
        }
        this.playing = false;
        this.sequencer.pause();
        this.cancelPendingVoices();
    }
    resume() {
        this.start();
    }
    togglePlayback() {
        if (this.playing) {
            this.pause();
        }
        else {
            this.resume();
        }
    }
    clear() {
        this.solver.clear();
        this.cancelPendingVoices();
    }
}
//# sourceMappingURL=sound.js.map