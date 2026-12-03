/**
 * A minimal, edge-tracking mock of the Web Audio API for running EffectsChain /
 * ConnectionManager logic under Node without a real audio device.
 *
 * Every connect()/disconnect() call is recorded on the source node as an edge in
 * an ES Set (mirroring the real spec's de-duplication of identical connections),
 * so tests can assert the exact state of the audio graph after rewiring.
 */

const EDGES = Symbol("outgoing edges");

export class MockAudioParam {
    public value: number;
    public readonly defaultValue: number;

    constructor(value = 0) {
        this.value = value;
        this.defaultValue = value;
    }

    public setValueAtTime(value: number) {
        this.value = value;
        return this;
    }

    public linearRampToValueAtTime(value: number) {
        this.value = value;
        return this;
    }

    public setTargetAtTime(value: number) {
        this.value = value;
        return this;
    }

    public cancelScheduledValues() {
        return this;
    }

    public cancelAndHoldAtTime() {
        return this;
    }

    public exponentialRampToValueAtTime(value: number) {
        this.value = value;
        return this;
    }
}

export class MockAudioNode {
    public context: MockAudioContext;
    public numberOfInputs: number = 1;
    public numberOfOutputs: number = 1;
    public channelCount: number = 2;
    public channelCountMode: string = "max";
    public channelInterpretation: string = "speakers";
    private [EDGES]: Set<MockAudioNode> = new Set();

    constructor(context: MockAudioContext) {
        this.context = context;
    }

    /**
     * Records an edge. Tuna's connectify shim rewrites the destination argument
     * to a wrapper's input node before this runs, exactly as in a real browser.
     */
    public connect(destination: MockAudioNode): MockAudioNode {
        this[EDGES].add(destination);
        return destination;
    }

    /**
     * Strict disconnect: disconnect(node) removes just that edge (and throws if
     * it never existed, like Chrome), disconnect() removes all edges.
     */
    public disconnect(destination?: MockAudioNode): void {
        if (destination === undefined) {
            this[EDGES].clear();
            return;
        }
        if (!this[EDGES].has(destination)) {
            throw new DOMException("Node is not connected to the given destination.", "InvalidStateError");
        }
        this[EDGES].delete(destination);
    }

    public addEventListener() { /* no-op */ }
    public removeEventListener() { /* no-op */ }
    public dispatchEvent() { return true; }
}

export class MockGainNode extends MockAudioNode {
    public gain: MockAudioParam = new MockAudioParam(1);
}

export class MockDelayNode extends MockAudioNode {
    public delayTime: MockAudioParam = new MockAudioParam(0);
}

export class MockBiquadFilterNode extends MockAudioNode {
    public frequency: MockAudioParam = new MockAudioParam(350);
    public detune: MockAudioParam = new MockAudioParam(0);
    public Q: MockAudioParam = new MockAudioParam(1);
    public gain: MockAudioParam = new MockAudioParam(0);
    public type: string = "lowpass";
}

export class MockDynamicsCompressorNode extends MockAudioNode {
    public threshold: MockAudioParam = new MockAudioParam(-24);
    public knee: MockAudioParam = new MockAudioParam(30);
    public ratio: MockAudioParam = new MockAudioParam(12);
    public attack: MockAudioParam = new MockAudioParam(0.003);
    public release: MockAudioParam = new MockAudioParam(0.25);
    public reduction: number = 0;
}

export class MockWaveShaperNode extends MockAudioNode {
    public curve: Float32Array | null = null;
    public oversample: string = "none";
}

export class MockStereoPannerNode extends MockAudioNode {
    public pan: MockAudioParam = new MockAudioParam(0);
}

export class MockConvolverNode extends MockAudioNode {
    public buffer: AudioBuffer | null = null;
    public normalize: boolean = true;
}

export class MockScriptProcessorNode extends MockAudioNode {
    public bufferSize: number;
    public onaudioprocess: ((event: any) => void) | null = null;

    constructor(context: MockAudioContext, bufferSize: number) {
        super(context);
        this.bufferSize = bufferSize;
    }
}

/**
 * Returns the raw target nodes this node currently feeds.
 */
export function outgoingEdges(node: any): MockAudioNode[] {
    const edges = (node as any)[EDGES];
    return edges ? Array.from(edges) : [];
}

export function isConnected(from: any, to: any): boolean {
    const edges = (from as any)[EDGES];
    return edges ? edges.has(to) : false;
}

export class MockAudioContext {
    public destination: MockAudioNode;
    public currentTime: number = 0;
    public sampleRate: number = 44100;
    public state: string = "running";
    public __connectified__: boolean = false;

    constructor() {
        this.destination = new MockAudioNode(this);
    }

    public createGain(): MockGainNode {
        return new MockGainNode(this);
    }

    public createDelay(): MockDelayNode {
        return new MockDelayNode(this);
    }

    public createBiquadFilter(): MockBiquadFilterNode {
        return new MockBiquadFilterNode(this);
    }

    public createDynamicsCompressor(): MockDynamicsCompressorNode {
        return new MockDynamicsCompressorNode(this);
    }

    public createWaveShaper(): MockWaveShaperNode {
        return new MockWaveShaperNode(this);
    }

    public createStereoPanner(): MockStereoPannerNode {
        return new MockStereoPannerNode(this);
    }

    public createConvolver(): MockConvolverNode {
        return new MockConvolverNode(this);
    }

    public createScriptProcessor(bufferSize: number): MockScriptProcessorNode {
        return new MockScriptProcessorNode(this, bufferSize);
    }

    public decodeAudioData(_data: ArrayBuffer, success?: (buffer: AudioBuffer) => void): Promise<AudioBuffer> {
        const fakeBuffer = { length: 1, duration: 1, sampleRate: 44100, numberOfChannels: 1, getChannelData: () => new Float32Array(1) } as unknown as AudioBuffer;
        if (success) {
            success(fakeBuffer);
        }
        return Promise.resolve(fakeBuffer);
    }

    public close() {
        this.state = "closed";
        return Promise.resolve();
    }
}

/**
 * Installs the mock Web Audio classes (plus the DOMException tuna-adjacent code
 * may expect) onto the global object. Must be imported before EffectsChain runs.
 */
export function installMockAudio(): MockAudioContext {
    const g = globalThis as any;
    g.AudioNode = MockAudioNode;
    g.AudioParam = MockAudioParam;
    g.GainNode = MockGainNode;
    g.DOMException = g.DOMException || class DOMException extends Error {
        public name: string;
        constructor(message: string, name: string = "Error") {
            super(message);
            this.name = name;
        }
    };
    // Tuna's Convolver/Cabinet constructors fire an XHR for an impulse file.
    g.XMLHttpRequest = g.XMLHttpRequest || class XMLHttpRequest {
        public readyState: number = 0;
        public status: number = 0;
        public response: any = null;
        public responseType: string = "";
        public onreadystatechange: (() => void) | null = null;
        public open() { /* no-op */ }
        public send() { /* no-op */ }
        public abort() { /* no-op */ }
        public setRequestHeader() { /* no-op */ }
    };
    return new MockAudioContext();
}
