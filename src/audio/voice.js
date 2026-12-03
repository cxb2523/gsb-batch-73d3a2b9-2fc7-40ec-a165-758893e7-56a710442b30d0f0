import Notes from './notes'
import AudioObj from './audioobj'
import OscScope from '../ui/oscilloscope';

export default class Voice extends AudioObj {
    constructor(actx, name) {
        super(actx, name)

        // Main oscillator
        this.osc = actx.createOscillator()
        this.osc.start()

        // Amplifier
        this.vca = this.ctx.createGain()
        this.vca.gain.value = 0
        this.osc.connect(this.vca)
            // this.vca.connect(this.ctx.destination)

        // Octave and _transpose properties
        this._octave = 0
        this._transpose = 0

        this._volume = 1;
        this._attack = 0;
        this._release = 0;
        this._note = {
            freq: -1
        }

        this._enabled = 1
    }

    setWave(wave) {
        if (!_.includes(['sine', 'square', 'sawtooth', 'triangle', 'custom'], wave)) throw ('Voice (' + this.id + '): Invalid waveform')
        this._wave = wave
        return this
    }

    setFreqEnvelope(env, tc) {
        this.freqEnvelopeTc = tc || 0.5
        this.freqEnvelope = env
        return this
    }

    setNote(note) {
        // Update waveform
        if (this.osc.type !== this._wave) this.osc.type = this._wave

        // Copy note as property
        this._note = _.clone(note);

        // Transpose note
        note = Notes.transpose(note, this._octave * 12 + this._transpose)

        // Set based on frequency envelope
        switch (this.freqEnvelope) {
            case 'tween':
                this.osc.frequency.setTargetAtTime(note.freq, this.ctx.currentTime, this.freqEnvelopeTc);
                break;
            default:
                this.osc.frequency.setValueAtTime(note.freq, this.ctx.currentTime)
        }

        return this
    }

    // Control

    // Trigger (or retrigger) the envelope for a note event. Unlike a
    // held-key note, every sequencer step is a fresh event: even when the
    // previous step is still ringing (`_playing` is true) the attack must be
    // restarted and the step's own volume applied, otherwise repeated pitches
    // or notes following a rest keep the stale envelope/level.
    play() {
        this._playing = true;

        const now = this.ctx.currentTime
        const gain = this.vca.gain

        // Cancel any in-flight automation and re-anchor at the near-zero
        // attack floor. We schedule explicit values instead of reading
        // `gain.value`, which reports the last set value rather than the
        // interpolated level of a running ramp.
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(this._enabled * 0.0005, now)
        gain.linearRampToValueAtTime(this._enabled * this._volume * 0.5, this.ctx.currentTime + 0.03 + this._attack)

        return this
    }

    // Begin the release tail. The ramp starts from the level currently
    // sounding (cancelAndHoldAtTime computes the interpolated value when
    // available) so stop() actually lets the voice fade out instead of
    // jumping to zero / ramping upward from a stale `gain.value`.
    stop() {
        if (!this._playing) return
        this._playing = false

        const now = this.ctx.currentTime
        const gain = this.vca.gain
        const releaseEnd = now + 0.03 + this._release

        if (typeof gain.cancelAndHoldAtTime === 'function') {
            gain.cancelAndHoldAtTime(now)
        } else {
            gain.cancelScheduledValues(now)
            gain.setValueAtTime(this._enabled * this._volume * 0.5, now)
        }
        gain.linearRampToValueAtTime(this._enabled * 0.0005, releaseEnd)

        return this
    }

    enable(setting) {
        this._enabled = setting ? 1 : 0;
    }

    // Full Octave Transpose

    setOctave(oct) {
        this._octave = _.clamp(oct, 0, 11)
        return this
    }

    upOctave() {
        this._octave = _.clamp(this._octave + 1, 0, 11)
    }

    downOctave() {
        this._octave = _.clamp(this._octave - 1, 0, 11)
    }

    // Transpose

    setTranspose(delta) {
        this._transpose = _.clamp(delta, -11, 12)
        return this
    }

    upTranspose() {
        this._transpose = _.clamp(this._transpose + 1, -11, 12)
    }

    downTranspose() {
        this._transpose = _.clamp(this._transpose - 1, -11, 12)
    }

    // Volume. Ignore non-finite values (e.g. an uninitialised step volume)
    // so an envelope target can never become NaN.
    setVolume(volume) {
        if (typeof volume === 'number' && isFinite(volume)) this._volume = volume
        return this
    }

    // Attack and release

    setAttack(t) {
        this._attack = t
        return this
    }

    setRelease(t) {
        this._release = t
        return this
    }

    // Oscilloscope

    connectOscilloscope(scope) {
        this.vca.connect(scope)
    }
}
