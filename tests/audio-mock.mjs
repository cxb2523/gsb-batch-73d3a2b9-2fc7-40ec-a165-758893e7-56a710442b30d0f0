// Minimal, dependency-free Web Audio API mock used by the CometSynth Node tests.
//
// It models exactly the parts of the Web Audio graph that CometSynth relies on:
//   - AudioContext with sampleRate / currentTime / destination
//   - AudioNode.connect() / disconnect() with a shared edge table per context
//   - AudioParam (.value and the common automation methods)
//   - GainNode, OscillatorNode, BiquadFilterNode, DynamicsCompressorNode,
//     WaveShaperNode, ConvolverNode, AnalyserNode, PeriodicWave, AudioBuffer
//
// Connection topology is recorded as edges on the context so tests can assert
// the exact single path through the effect chain and per-voice graphs.

let next_node_id = 1;

class MockAudioParam {
	constructor(value = 0) {
		this.value = value;
		this.defaultValue = value;
	}
	setValueAtTime(value) {
		this.value = value;
		return this;
	}
	linearRampToValueAtTime(value) {
		this.value = value;
		return this;
	}
	exponentialRampToValueAtTime(value) {
		this.value = value;
		return this;
	}
	setTargetAtTime(value) {
		this.value = value;
		return this;
	}
	cancelScheduledValues() {
		return this;
	}
	cancelAndHoldAtTime() {
		return this;
	}
}

class MockAudioNode {
	constructor(context) {
		this.context = context;
		this.node_id = next_node_id++;
		this.connected = false;
	}

	connect(destination, output_index = 0, input_index = 0) {
		if (!destination || typeof destination !== 'object') {
			throw new TypeError('MockAudioNode.connect: destination must be an AudioNode');
		}
		const edges = this.context.edges;
		const duplicate = edges.some(
			(edge) =>
				edge.from === this &&
				edge.to === destination &&
				edge.outputIndex === output_index &&
				edge.inputIndex === input_index
		);
		if (!duplicate) {
			edges.push({ from: this, to: destination, outputIndex: output_index, inputIndex: input_index });
		}
		this.connected = true;
		return destination;
	}

	disconnect(destination) {
		const edges = this.context.edges;
		if (destination === undefined || destination === null) {
			this.context.edges = edges.filter((edge) => edge.from !== this);
		} else {
			this.context.edges = edges.filter(
				(edge) => !(edge.from === this && edge.to === destination)
			);
		}
		this.connected = this.context.edges.some((edge) => edge.from === this);
		return undefined;
	}
}

class MockGainNode extends MockAudioNode {
	constructor(context, options = {}) {
		super(context);
		this.gain = new MockAudioParam(options.gain ?? 1);
	}
}

class MockDynamicsCompressorNode extends MockAudioNode {
	constructor(context) {
		super(context);
		this.threshold = new MockAudioParam(-24);
		this.knee = new MockAudioParam(30);
		this.ratio = new MockAudioParam(12);
		this.attack = new MockAudioParam(0.003);
		this.release = new MockAudioParam(0.25);
	}
}

class MockWaveShaperNode extends MockAudioNode {
	constructor(context) {
		super(context);
		this.curve = null;
		this.oversample = 'none';
	}
}

class MockConvolverNode extends MockAudioNode {
	constructor(context) {
		super(context);
		this.buffer = null;
		this.normalize = true;
	}
}

class MockAnalyserNode extends MockAudioNode {
	constructor(context) {
		super(context);
		this.fftSize = 2048;
		this.smoothingTimeConstant = 0.8;
		this.minDecibels = -100;
		this.maxDecibels = -30;
	}
	get frequencyBinCount() {
		return this.fftSize / 2;
	}
	getByteFrequencyData(array) {
		array.fill(0);
	}
	getByteTimeDomainData(array) {
		array.fill(128);
	}
}

class MockBiquadFilterNode extends MockAudioNode {
	constructor(context, options = {}) {
		super(context);
		this.type = options.type || 'lowpass';
		this.Q = new MockAudioParam(options.Q ?? 1);
		this.detune = new MockAudioParam(options.detune ?? 0);
		this.frequency = new MockAudioParam(options.frequency ?? context.sampleRate / 2);
		this.gain = new MockAudioParam(options.gain ?? 0);
	}
}

class MockOscillatorNode extends MockAudioNode {
	constructor(context, options = {}) {
		super(context);
		this.type = options.type || 'sine';
		this.frequency = new MockAudioParam(options.frequency ?? 440);
		this.detune = new MockAudioParam(options.detune ?? 0);
		this.periodicWave = options.periodicWave || null;
		this.started = false;
		this.stopped = false;
		this.start_when = null;
		this.stop_when = null;
		this.calls = [];
	}
	start(when = 0) {
		if (this.started) {
			throw new Error('InvalidStateError: OscillatorNode.start() called more than once');
		}
		this.started = true;
		this.start_when = when;
		this.calls.push({ method: 'start', when });
		this.context.record(this, 'start', { when });
	}
	stop(when) {
		if (!this.started) {
			throw new Error('InvalidStateError: OscillatorNode.stop() before start()');
		}
		if (this.stopped) {
			// Browsers tolerate a second stop; the mock records it but stays safe.
			this.calls.push({ method: 'stop', when, duplicate: true });
			return;
		}
		this.stopped = true;
		this.stop_when = when ?? 0;
		this.calls.push({ method: 'stop', when: this.stop_when });
		this.context.record(this, 'stop', { when: this.stop_when });
	}
}

class MockPeriodicWave {
	constructor(context, options = {}) {
		this.context = context;
		this.real = options.real;
		this.imag = options.imag;
	}
}

class MockAudioBuffer {
	constructor(options = {}) {
		this.numberOfChannels = options.numberOfChannels ?? 2;
		this.length = options.length ?? 1024;
		this.sampleRate = options.sampleRate ?? 44100;
		this._channels = [];
		for (let c = 0; c < this.numberOfChannels; ++c) {
			this._channels.push(new Float32Array(this.length));
		}
	}
	getChannelData(channel) {
		return this._channels[channel];
	}
}

class MockAudioContext {
	constructor(options = {}) {
		this.sampleRate = options.sampleRate ?? 44100;
		this.currentTime = options.currentTime ?? 1.234;
		this.state = 'running';
		this.destination = new MockAudioNode(this);
		this.edges = [];
		this.eventLog = [];
		this._node_classes = {
			AudioNode: MockAudioNode,
			GainNode: MockGainNode,
			DynamicsCompressorNode: MockDynamicsCompressorNode,
			WaveShaperNode: MockWaveShaperNode,
			ConvolverNode: MockConvolverNode,
			AnalyserNode: MockAnalyserNode,
			BiquadFilterNode: MockBiquadFilterNode,
			OscillatorNode: MockOscillatorNode,
			PeriodicWave: MockPeriodicWave,
			AudioBuffer: MockAudioBuffer
		};
	}
	record(node, type, detail = {}) {
		this.eventLog.push({ seq: this.eventLog.length, node, type, ...detail });
	}
	createBuffer(number_of_channels, length, sample_rate) {
		return new MockAudioBuffer({ numberOfChannels: number_of_channels, length, sampleRate: sample_rate });
	}
	decodeAudioData(data) {
		return Promise.resolve(new MockAudioBuffer({ length: (data && data.byteLength) || 1024 }));
	}
	close() {
		this.state = 'closed';
		return Promise.resolve();
	}
	resume() {
		this.state = 'running';
		return Promise.resolve();
	}
}

// Installs the mock constructors as globals so modules written against the real
// Web Audio globals (`new GainNode(ctx, ...)`) work under Node.
function installMockWebAudio() {
	const globals = globalThis;
	globals.AudioContext = MockAudioContext;
	globals.AudioNode = MockAudioNode;
	globals.GainNode = MockGainNode;
	globals.DynamicsCompressorNode = MockDynamicsCompressorNode;
	globals.WaveShaperNode = MockWaveShaperNode;
	globals.ConvolverNode = MockConvolverNode;
	globals.AnalyserNode = MockAnalyserNode;
	globals.BiquadFilterNode = MockBiquadFilterNode;
	globals.OscillatorNode = MockOscillatorNode;
	globals.PeriodicWave = MockPeriodicWave;
	globals.AudioBuffer = MockAudioBuffer;
	return {
		AudioContext: MockAudioContext,
		AudioNode: MockAudioNode,
		GainNode: MockGainNode,
		DynamicsCompressorNode: MockDynamicsCompressorNode,
		WaveShaperNode: MockWaveShaperNode,
		ConvolverNode: MockConvolverNode,
		AnalyserNode: MockAnalyserNode,
		BiquadFilterNode: MockBiquadFilterNode,
		OscillatorNode: MockOscillatorNode,
		PeriodicWave: MockPeriodicWave,
		AudioBuffer: MockAudioBuffer
	};
}

// --- Graph inspection helpers -------------------------------------------------

function out_edges(context, node) {
	return context.edges.filter((edge) => edge.from === node);
}

function in_edges(context, node) {
	return context.edges.filter((edge) => edge.to === node);
}

function out_nodes(context, node) {
	return out_edges(context, node).map((edge) => edge.to);
}

function edge_exists(context, from, to) {
	return context.edges.some((edge) => edge.from === from && edge.to === to);
}

// Walks the fixed chain from compressor to analyser and returns the ordered
// list of chain node names actually reachable. Asserts (via the test) that
// every chain node has exactly one forward edge inside the chain.
function chain_path(synth) {
	const context = synth.context;
	const nodes = synth.nodes;
	const name_by_node = new Map(Object.entries(nodes).map(([name, node]) => [node, name]));
	const chain_nodes = new Set(Object.values(nodes));
	const path = ['compressor'];
	let current = nodes.compressor;
	const visited = new Set([current]);
	for (;;) {
		const forward = out_edges(context, current).filter((edge) => chain_nodes.has(edge.to));
		if (forward.length === 0) {
			break;
		}
		if (forward.length > 1) {
			throw new Error(
				`chain node ${name_by_node.get(current)} has ${forward.length} forward chain edges: ` +
					forward.map((e) => name_by_node.get(e.to)).join(', ')
			);
		}
		current = forward[0].to;
		if (visited.has(current)) {
			throw new Error('cycle detected in effect chain');
		}
		visited.add(current);
		path.push(name_by_node.get(current));
		if (current === nodes.analyser) {
			break;
		}
	}
	return path;
}

function chain_internal_edges(synth) {
	const chain_nodes = new Set(Object.values(synth.nodes));
	return synth.context.edges.filter((edge) => chain_nodes.has(edge.from) && chain_nodes.has(edge.to));
}

export {
	MockAudioContext,
	MockAudioBuffer,
	MockOscillatorNode,
	MockPeriodicWave,
	installMockWebAudio,
	out_edges,
	in_edges,
	out_nodes,
	edge_exists,
	chain_path,
	chain_internal_edges
};
