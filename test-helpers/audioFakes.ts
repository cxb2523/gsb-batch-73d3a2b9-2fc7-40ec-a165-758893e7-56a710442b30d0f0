/* eslint-disable jsdoc/require-jsdoc, max-classes-per-file */

/**
 * Minimal, manually constructible stand-in for an {@link AudioNode}.
 * It records connections so tests can verify that source nodes are connected
 * and disconnected at the right times.
 */
export class FakeAudioNode {
    public readonly context: FakeAudioContext;

    public readonly connectedTo = new Set<FakeAudioNode>();

    public constructor(context: FakeAudioContext) {
        this.context = context;
    }

    public connect(destination: FakeAudioNode): FakeAudioNode {
        this.connectedTo.add(destination);
        return destination;
    }

    public disconnect(destination?: FakeAudioNode): void {
        if (destination) this.connectedTo.delete(destination);
        else this.connectedTo.clear();
    }
}

export class FakeAudioParam {
    public value: number;

    public constructor(value = 0) {
        this.value = value;
    }
}

/**
 * Minimal, manually constructible stand-in for an {@link AudioBufferSourceNode}.
 * It keeps track of start/stop/disconnect calls and lets tests fire the "ended" event manually.
 */
export class FakeAudioBufferSourceNode {
    public readonly context: FakeAudioContext;

    public buffer: AudioBuffer | null = null;

    public readonly connectedTo = new Set<FakeAudioNode>();

    private readonly endedListeners = new Set<() => void>();

    public startCount = 0;

    public stopCount = 0;

    public disconnectCount = 0;

    public constructor(context: FakeAudioContext, options?: AudioBufferSourceOptions) {
        this.context = context;
        if (options && options.buffer !== undefined) this.buffer = options.buffer;
    }

    public connect(destination: FakeAudioNode): FakeAudioNode {
        this.connectedTo.add(destination);
        return destination;
    }

    public disconnect(): void {
        this.disconnectCount++;
        this.connectedTo.clear();
    }

    public start(): void {
        if (this.startCount > 0) throw new Error("FakeAudioBufferSourceNode: start() can only be called once");
        this.startCount++;
    }

    public stop(): void {
        if (this.stopCount > 0) throw new Error("FakeAudioBufferSourceNode: stop() can only be called once");
        this.stopCount++;
    }

    public addEventListener(type: string, listener: () => void): void {
        if (type === "ended") this.endedListeners.add(listener);
    }

    public removeEventListener(type: string, listener: () => void): void {
        if (type === "ended") this.endedListeners.delete(listener);
    }

    /** Simulate the browser firing the "ended" event when the buffer finished playing. */
    public fireEnded(): void {
        for (const listener of [...this.endedListeners]) listener();
    }
}

export class FakeGainNode extends FakeAudioNode {
    public readonly gain = new FakeAudioParam(1);
}

export class FakePannerNode extends FakeAudioNode {
    public readonly positionX = new FakeAudioParam();

    public readonly positionY = new FakeAudioParam();

    public readonly positionZ = new FakeAudioParam();

    public readonly orientationX = new FakeAudioParam();

    public readonly orientationY = new FakeAudioParam();

    public readonly orientationZ = new FakeAudioParam();

    public coneInnerAngle = 360;

    public coneOuterAngle = 0;

    public coneOuterGain = 0;

    public distanceModel: DistanceModelType = "inverse";

    public maxDistance = 10000;

    public panningModel: PanningModelType = "equalpower";

    public refDistance = 1;

    public rolloffFactor = 1;
}

/**
 * Minimal, manually constructible stand-in for an {@link BaseAudioContext}.
 */
export class FakeAudioContext {
    public readonly destination = new FakeAudioNode(this);

    public createPanner(): FakePannerNode {
        return new FakePannerNode(this);
    }

    public createGain(): FakeGainNode {
        return new FakeGainNode(this);
    }
}

/**
 * Install the fakes as the global `AudioBufferSourceNode` constructor used by
 * the library when creating source nodes. Returns a function to restore the previous value.
 * @returns A function that restores the global environment when called.
 */
export function installAudioFakes(): () => void {
    const globalObject = globalThis as unknown as Record<string, unknown>;
    const previous = globalObject.AudioBufferSourceNode;
    globalObject.AudioBufferSourceNode = FakeAudioBufferSourceNode;
    return () => {
        if (previous === undefined) delete globalObject.AudioBufferSourceNode;
        else globalObject.AudioBufferSourceNode = previous;
    };
}

/**
 * Cast a fake node to the library's expected type. The fakes implement exactly the
 * surface the library touches, so the cast is safe within these tests.
 * @param node The fake node to cast.
 * @returns The same node typed as the Web Audio interface.
 */
export function asAudioNode<T extends AudioNode>(node: FakeAudioNode): T {
    return node as unknown as T;
}

/**
 * Read the recorded connections of a fake node through its Web Audio type.
 * @param node The node (typically a library-typed panner or gain node) to inspect.
 * @returns The set of fake nodes this node is currently connected to.
 */
export function connectionsOf(node: AudioNode): Set<FakeAudioNode> {
    return (node as unknown as FakeAudioNode).connectedTo;
}
