/**
 * Minimal in-memory stand-in for the parts of Tone.js used by the app.
 *
 * It implements a virtual Transport (ticks, repeat events, bpm and time
 * signature) so the sequencing behaviour can be exercised deterministically
 * in Node, without a real Web Audio context.
 */

class Param {
    constructor(value) {
        this.value = value;
    }
}

class FakeNode {
    constructor(...args) {
        this._args = args;
        this._connections = [];
        this.disposed = false;
        this.numberOfOutputs = 1;
    }

    toMaster() {
        return this;
    }

    chain(...nodes) {
        this._connections.push(...nodes);
        return this;
    }

    disconnect() {
        this._connections = [];
        return this;
    }

    dispose() {
        this.disposed = true;
        this._connections = [];
        return this;
    }
}

class Gain extends FakeNode {
    constructor(value) {
        super();
        this.gain = new Param(value === undefined ? 1 : value);
    }
}

class Channel extends FakeNode {
    constructor() {
        super();
        this.pan = new Param(0);
    }
}

class PitchShift extends FakeNode {
    constructor() {
        super();
        this.wet = new Param(0);
        this.pitch = 0;
    }
}

class FeedbackDelay extends FakeNode {
    constructor(delayTime, feedback) {
        super();
        this.delayTime = new Param(delayTime === undefined ? 0.3 : delayTime);
        this.feedback = new Param(feedback === undefined ? 0.4 : feedback);
    }
}

class JCReverb extends FakeNode {
    constructor(roomSize) {
        super();
        this.roomSize = new Param(roomSize === undefined ? 0.8 : roomSize);
    }
}

class Reverb extends FakeNode {
    generate() {
        return this;
    }
}

class SamplerNode extends FakeNode {
    constructor(options) {
        super(options);
        this._samples = options || {};
        this.playedNotes = [];
    }

    add(note, url) {
        this._samples[note] = url;
    }

    triggerAttackRelease(note) {
        this.playedNotes.push(note);
    }
}

class MonoSynthNode extends FakeNode {
    constructor() {
        super();
        this.envelope = { attack: 0, decay: 0, sustain: 0, release: 0 };
        this.filterEnvelope = { attack: 0, decay: 0, sustain: 0, octaves: 0 };
        this.filter = { frequency: new Param(0) };
        this.oscillator = { spread: 0, type: "sawtooth" };
        this.volume = new Param(0);
        this.playedNotes = [];
    }

    triggerAttackRelease(note) {
        this.playedNotes.push(note);
    }
}

class Transport {
    constructor() {
        this.PPQ = 192;
        this.bpm = { value: 120 };
        this.timeSignature = [4, 4];
        this._ticks = 0;
        this._running = false;
        this._nextId = 0;
        this._events = new Map();
    }

    /**
     * Same contract as Tone.Transport.scheduleRepeat(callback, interval,
     * start, duration). Intervals are "bar:beat" strings, converted to
     * ticks of quarter-note beats.
     */
    scheduleRepeat(callback, interval, start) {
        const intervalTicks = this._toTicks(interval);
        const startTicks = this._toTicks(start === undefined ? 0 : start);
        const id = ++this._nextId;
        let nextTick = startTicks;

        // when the transport is already running, Tone aligns the next
        // repetition to the next interval boundary (TransportRepeatEvent
        // ._restart)
        if (this._running && this._ticks > startTicks) {
            nextTick = startTicks +
                Math.ceil((this._ticks - startTicks) / intervalTicks) * intervalTicks;
        }

        this._events.set(id, {
            callback,
            intervalTicks,
            startTicks,
            nextTick
        });
        return id;
    }

    clear(id) {
        this._events.delete(id);
        return this;
    }

    start() {
        this._running = true;
        return this;
    }

    stop() {
        this._running = false;
        this._ticks = 0;
        this._events.forEach(e => {
            e.nextTick = e.startTicks;
        });
        return this;
    }

    /**
     * Moves the virtual clock forward and fires due repeat events.
     * @param ticks number of ticks to advance
     */
    advance(ticks) {
        if (!this._running) {
            return;
        }

        const target = this._ticks + ticks;

        while (true) {
            let dueId = null;
            let due = Infinity;
            this._events.forEach((e, id) => {
                if (e.nextTick <= target && e.nextTick < due) {
                    due = e.nextTick;
                    dueId = id;
                }
            });

            if (dueId === null) {
                break;
            }

            this._ticks = due;
            const event = this._events.get(dueId);
            event.callback(due);
            event.nextTick += event.intervalTicks;
        }

        this._ticks = target;
    }

    /**
     * Resets the transport completely (used between tests).
     */
    reset() {
        this._running = false;
        this._ticks = 0;
        this.bpm.value = 120;
        this.timeSignature = [4, 4];
        this._events.clear();
        return this;
    }

    get ticks() {
        return this._ticks;
    }

    get seconds() {
        return this._ticks / this.PPQ * (60 / this.bpm.value);
    }

    get running() {
        return this._running;
    }

    _toTicks(value) {
        if (typeof value === "number") {
            return value;
        }

        // "bar:beat[:sixteenth]" notation, e.g. "0:2"
        const parts = String(value).split(":").map(parseFloat);
        const beats = (parts[0] || 0) * this.timeSignature[0] +
            (parts[1] || 0) +
            (parts[2] || 0) / 4;
        return Math.round(beats * this.PPQ);
    }
}

let transportInstance = null;

/**
 * Installs the fake Tone namespace as a global and returns it.
 */
export function installFakeTone(target = globalThis) {
    const Master = new FakeNode();
    const transport = new Transport();
    transportInstance = transport;

    const Tone = {
        Gain,
        Channel,
        PitchShift,
        FeedbackDelay,
        JCReverb,
        Reverb,
        Sampler: SamplerNode,
        MonoSynth: MonoSynthNode,
        Transport: transport,
        Master
    };

    target.Tone = Tone;
    return Tone;
}

/**
 * Returns the virtual transport currently installed.
 */
export function getTransport() {
    return transportInstance;
}

export { FakeNode, Param };
