import Notes from './notes'

/*
 * Sequencer
 *
 * Single source of truth for playback state. Start/stop, tempo changes and
 * step advancement all flow through the same `_currentStep` / `_playing` /
 * `_lastNote` fields so the LED, the scheduled voices and the sequence data
 * can never drift apart.
 *
 * State semantics
 * ---------------
 * `_currentStep` is ALWAYS the step that was last dispatched to the voices
 * (and therefore the step the red LED should show). It is kept in the range
 * [0, _length - 1] and wraps back to 0 after the last step.
 *
 * `_lastNote` (kept in sync with the legacy `_prevNote` field) is the note
 * record of the step currently/last dispatched, or `null` when that step is
 * a rest or after stop has reset the playback state.
 */
export default class Sequencer {
    constructor() {
        // Voice array
        this._voices = []
        this._seq = []
        this._currentSequenceNum = 0
        this._length = 8
        this._bpm = 120

        // Shared playback state
        this._playing = false
        this._interval = null      // pending scheduler timer (setTimeout handle)
        this._currentStep = 0      // step actually dispatched / lit by the LED
        this._lastNote = null      // note record of the last dispatched step
        this._prevNote = null      // legacy alias of `_lastNote`
    }

    // Connect a voice
    connect(voice) {
        this._voices.push(voice)
        return this
    }

    // Set bpm. Tempo is only a rhythm parameter: it never resets the current
    // step, never touches the previous-note record and never interrupts a
    // sounding voice. The scheduler picks the new duration up when it arms
    // the next step.
    setBPM(bpm) {
        this._bpm = bpm
        return this
    }

    // Set sequencer length. Step wrapping always uses `_length`.
    setLength(len) {
        this._length = len
        // Keep the active pointer inside the new range.
        if (this._currentStep >= this._length) this._currentStep = 0
        return this
    }

    // Duration of one step in milliseconds. Guard against non-positive tempo.
    _stepDurationMs() {
        let bpm = (typeof this._bpm === 'number' && isFinite(this._bpm) && this._bpm > 0) ? this._bpm : 1
        return 60 * 1000 / bpm
    }

    // Start sequencer from step 1 (index 0) with a clean state.
    play() {
        // Already running: nothing to restart. A fresh start always goes
        // through stop() first, which resets the pointer and note record.
        if (this._playing) return this

        this._playing = true

        // Some browsers create the AudioContext suspended before a user
        // gesture; a Seq Enable click is a gesture, so nudge the contexts.
        this._voices.forEach(v => {
            if (v.ctx && v.ctx.state === 'suspended' && typeof v.ctx.resume === 'function') {
                let resumed = v.ctx.resume()
                if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
            }
        })

        // Clean playback state: step 1 and no carried-over note.
        this._currentStep = 0
        this._lastNote = null
        this._prevNote = null

        this._stopScheduler()

        // Dispatch step 0 immediately so the first step is never missed
        // (and the LED lights step 1 at once), then arm the tempo scheduler
        // for the following steps.
        this._dispatchCurrent()
        this._startScheduler()

        return this
    }

    // Stop sequencer: clear the timer, let every voice run its release tail,
    // and reset the pointer plus the previous-note record so the next play()
    // starts cleanly from step 1.
    stop() {
        this._playing = false
        this._stopScheduler()

        // Ask all voices to release. Their release ramps are allowed to finish
        // naturally; we do not cancel or kill them here.
        this._voices.forEach(o => {
            if (o && typeof o.stop === 'function') o.stop()
        })

        // Reset the shared pointer / residual-note state.
        this._currentStep = 0
        this._lastNote = null
        this._prevNote = null

        return this
    }

    // Start the recursive step scheduler. Each tick advances one step and
    // re-arms itself using the current BPM, so tempo changes apply at the
    // next step boundary without tearing down the playback state.
    _startScheduler() {
        this._stopScheduler()
        let tick = () => {
            this._interval = null
            if (!this._playing) return
            this._advanceSeq()
            if (this._playing) this._interval = setTimeout(tick, this._stepDurationMs())
        }
        this._interval = setTimeout(tick, this._stepDurationMs())
    }

    _stopScheduler() {
        if (this._interval !== null && this._interval !== undefined) {
            clearTimeout(this._interval)
            this._interval = null
        }
    }

    // Timer entry point: move the pointer to the next step (wrapping at
    // `_length`) and dispatch it.
    _advanceSeq() {
        this._currentStep = (this._currentStep + 1) % this._length
        this._dispatchCurrent()
    }

    // Dispatch the step currently pointed at. This is the only place where
    // sequence data is mapped onto voices and playback state is updated.
    _dispatchCurrent() {
        let step = this._currentStep
        let note = this.seq.getNote(step)
        let volume = this.seq.getVolume(step)

        if (note) {
            // Sounding step: record the note so later transitions can compare
            // against exactly what was scheduled.
            this._lastNote = note
            this._prevNote = note

            this._voices.forEach(v => {
                v.setNote(note)
                // Steps authored without an explicit volume keep the voice's
                // current/default level instead of becoming NaN.
                if (typeof volume === 'number' && isFinite(volume)) v.setVolume(volume)
                // Always retrigger so this step's pitch AND volume take effect
                // (including repeated pitches and notes after a rest).
                v.play()
            })
        } else {
            // Rest step: silence every voice through its release and clear the
            // residual note. The next sounding step must not inherit this
            // step's absence as the previous pitch/volume.
            this._lastNote = null
            this._prevNote = null
            this._voices.forEach(v => {
                if (v && typeof v.stop === 'function') v.stop()
            })
        }

        return this
    }

    // Snapshot of the shared playback state (handy for scripts/tests/UI).
    getState() {
        return {
            playing: this._playing,
            currentStep: this._currentStep,
            length: this._length,
            bpm: this._bpm,
            lastNote: this._lastNote
        }
    }

    // Set the current sequence
    setSequence(num) {
        this._currentSequenceNum = num
        if (!_.isObject(this._seq[num])) this._seq[num] = new Sequence(this._length)
        return this
    }

    // Get the current sequence
    get seq() {
        if (!_.isObject(this._seq[this._currentSequenceNum])) this._seq[this._currentSequenceNum] = new Sequence(this._length)
        return this._seq[this._currentSequenceNum]
    }
}

class Sequence {
    constructor(len) {
        this._length = len
        for (this._data = []; this._data.push([]) < len;) ;
    }

    // Set note at step in sequence
    setNote(step, note) {
        if (!this._data[step]) this._data[step] = []
        this._data[step].note = note
    }

    // Set volume of note at step in sequence
    setVolume(step, volume) {
        if (!this._data[step]) this._data[step] = []
        this._data[step].volume = volume
    }

    // Clear note and volume at step in sequence
    clearNote(step) {
        delete this._data[step].note
        delete this._data[step].volume
    }

    // Get the note data at a given step
    getNote(step) {
        return this._data[step] ? this._data[step].note : undefined
    }

    // Get the volume data at a given step
    getVolume(step) {
        return this._data[step] ? this._data[step].volume : undefined
    }
}
