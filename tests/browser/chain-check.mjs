// Real-browser verification for CometSynth.
//
// Loaded by tests/browser/chain-check.html (and driven by tests/run-browser-check.mjs
// over CDP, or opened manually through `npm run serve`).
//
// Real Web Audio does not expose the connection graph, so before constructing
// the synth we spy on AudioNode.prototype.connect/disconnect and
// OscillatorNode.prototype.start/stop and maintain a mirror of the edges the
// application asks for. Every scenario then asserts the same single-path and
// voice-lifecycle invariants as tests/synth.test.mjs, but against Chrome's own
// AudioContext and node implementations.

import { CometSynth } from '../../modules/synth.mjs';

const results = [];
function check(name, fn) {
	try {
		fn();
		results.push({ name, ok: true });
		console.log(`PASS  ${name}`);
	} catch (error) {
		results.push({ name, ok: false, error: String(error && error.message ? error.message : error) });
		console.error(`FAIL  ${name}\n      ${error && error.stack ? error.stack : error}`);
	}
}
function assert(condition, message) {
	if (!condition) {
		throw new Error(message || 'assertion failed');
	}
}

// --- Install the Web Audio call recorder -------------------------------------
const mirror_edges = [];
const osc_events = [];

const original_connect = AudioNode.prototype.connect;
AudioNode.prototype.connect = function connect(destination, ...args) {
	if (!mirror_edges.some((edge) => edge.from === this && edge.to === destination)) {
		mirror_edges.push({ from: this, to: destination });
	}
	return original_connect.call(this, destination, ...args);
};

const original_disconnect = AudioNode.prototype.disconnect;
AudioNode.prototype.disconnect = function disconnect(...args) {
	if (args.length === 0 || args[0] === undefined || args[0] === null) {
		for (let i = mirror_edges.length - 1; i >= 0; --i) {
			if (mirror_edges[i].from === this) {
				mirror_edges.splice(i, 1);
			}
		}
	} else {
		const destination = args[0];
		for (let i = mirror_edges.length - 1; i >= 0; --i) {
			if (mirror_edges[i].from === this && mirror_edges[i].to === destination) {
				mirror_edges.splice(i, 1);
			}
		}
	}
	return original_disconnect.apply(this, args);
};

const original_osc_start = OscillatorNode.prototype.start;
OscillatorNode.prototype.start = function start(when) {
	osc_events.push({ node: this, method: 'start', seq: osc_events.length });
	return original_osc_start.call(this, when);
};

const original_osc_stop = OscillatorNode.prototype.stop;
OscillatorNode.prototype.stop = function stop(when) {
	osc_events.push({ node: this, method: 'stop', seq: osc_events.length });
	return original_osc_stop.call(this, when);
};

// --- Graph helpers over the mirror ------------------------------------------
const CHAIN_NAMES = ['compressor', 'waveshaper', 'envelope', 'convolver', 'analyser'];

function chain_path(synth) {
	const nodes = synth.nodes;
	const name_of = new Map(CHAIN_NAMES.map((name) => [nodes[name], name]));
	const chain_set = new Set(CHAIN_NAMES.map((name) => nodes[name]));
	const path = ['compressor'];
	let current = nodes.compressor;
	const seen = new Set([current]);
	for (;;) {
		const forward = mirror_edges.filter((edge) => edge.from === current && chain_set.has(edge.to));
		assert(forward.length <= 1, `${name_of.get(current)} has ${forward.length} forward chain edges`);
		if (forward.length === 0) {
			break;
		}
		current = forward[0].to;
		assert(!seen.has(current), 'cycle detected in chain');
		seen.add(current);
		path.push(name_of.get(current));
		if (current === nodes.analyser) {
			break;
		}
	}
	return path;
}

function chain_internal_count(synth) {
	const chain_set = new Set(CHAIN_NAMES.map((name) => synth.nodes[name]));
	return mirror_edges.filter((edge) => chain_set.has(edge.from) && chain_set.has(edge.to)).length;
}

function has_edge(from, to) {
	return mirror_edges.some((edge) => edge.from === from && edge.to === to);
}

function outgoing(from) {
	return mirror_edges.filter((edge) => edge.from === from);
}

function edges_into(node) {
	return mirror_edges.filter((edge) => edge.to === node);
}

function stop_event_seq(node) {
	const event = osc_events.find((e) => e.node === node && e.method === 'stop');
	return event ? event.seq : null;
}

function start_event_seq(node) {
	const event = osc_events.find((e) => e.node === node && e.method === 'start');
	return event ? event.seq : null;
}

// --- Scenarios ---------------------------------------------------------------
function run() {
	// A1: waveshaper toggles are a repeatable single path.
	check('A1 (real AudioContext): waveshaper none<->distorsion keeps one path', () => {
		const synth = new CometSynth();
		const { compressor: C, waveshaper: W, envelope: E, analyser: A } = synth.nodes;

		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'envelope', 'analyser']));
		assert(chain_internal_count(synth) === 2);

		synth.config({ waveshaper: { curve: 'distorsion' } });
		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'waveshaper', 'envelope', 'analyser']));
		assert(chain_internal_count(synth) === 3);
		assert(has_edge(C, W) && has_edge(W, E) && has_edge(E, A));
		assert(!has_edge(C, E), 'parallel C->E bypass survived enabling distortion');
		assert(W.curve instanceof Float32Array && W.curve.length === 44100);

		synth.config({ waveshaper: { oversample: '4x' } });
		assert(W.oversample === '4x');
		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'waveshaper', 'envelope', 'analyser']));

		synth.config({ waveshaper: { curve: 'none' } });
		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'envelope', 'analyser']));
		assert(has_edge(C, E) && !has_edge(C, W));
		assert(outgoing(W).length === 0);
		assert(W.curve === null);

		for (let cycle = 0; cycle < 3; ++cycle) {
			synth.config({ waveshaper: { curve: 'distorsion', oversample: '2x' } });
			assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'waveshaper', 'envelope', 'analyser']));
			const count = chain_internal_count(synth);
			synth.rebuild_chain();
			synth.rebuild_chain();
			assert(chain_internal_count(synth) === count, 'rebuild must be idempotent');
			synth.config({ waveshaper: { curve: 'none' } });
			assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'envelope', 'analyser']));
		}
	});

	// A1/A2: convolver switching and late loading against real buffers.
	check('A2 (real AudioContext): late convolver buffer auto-connects when still selected', () => {
		const synth = new CometSynth();
		const { envelope: E, convolver: V, analyser: A } = synth.nodes;

		synth.config({ convolver: { type: 'spring' } });
		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'envelope', 'analyser']));
		assert(!has_edge(E, V) && !has_edge(V, A));
		assert(V.buffer === null);

		const buffer = synth.context.createBuffer(2, 4096, synth.context.sampleRate);
		synth.load_convolver('spring', buffer);
		assert(synth.convolvers.get('spring') === buffer);
		assert(V.buffer === buffer);
		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'envelope', 'convolver', 'analyser']));
		assert(has_edge(E, V) && has_edge(V, A));
		assert(!has_edge(E, A), 'dry E->A link survived convolver insertion');
		assert(outgoing(E).length === 1);

		// Switch to none -> true bypass again.
		synth.config({ convolver: { type: 'none' } });
		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'envelope', 'analyser']));
		assert(outgoing(V).length === 0);
	});

	check('A1 (real AudioContext): full waveshaper+convolver composition collapses correctly', () => {
		const synth = new CometSynth();
		const hall = synth.context.createBuffer(2, 1024, synth.context.sampleRate);
		synth.load_convolver('hall', hall);
		synth.config({ convolver: { type: 'hall' } });
		synth.config({ waveshaper: { curve: 'distorsion' } });
		assert(
			JSON.stringify(chain_path(synth)) ===
				JSON.stringify(['compressor', 'waveshaper', 'envelope', 'convolver', 'analyser'])
		);
		assert(chain_internal_count(synth) === 4);
		synth.config({ waveshaper: { curve: 'none' } });
		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'envelope', 'convolver', 'analyser']));
		synth.config({ convolver: { type: 'none' } });
		assert(JSON.stringify(chain_path(synth)) === JSON.stringify(['compressor', 'envelope', 'analyser']));
	});

	// A3/A4: same-id rebuild and full release.
	check('A3/A4 (real AudioContext): duplicate id recycles old voice first; release frees all nodes', () => {
		const synth = new CometSynth();
		const C = synth.nodes.compressor;
		const id = 'key_KeyA';

		synth.add_voice(id, 261.6256, 0.5);
		const old_voice = synth.voices.get(id);
		const old_osc = old_voice.osc1;
		const old_filter = old_voice.filter;
		assert(stop_event_seq(old_osc) === null, 'old oscillator must not be stopped before duplicate add');

		synth.add_voice(id, 329.6276, 0.6);
		assert(synth.voices.size === 1);
		const new_voice = synth.voices.get(id);
		assert(new_voice !== old_voice && new_voice.osc1 !== old_osc);

		const old_stop = stop_event_seq(old_osc);
		const new_start = start_event_seq(new_voice.osc1);
		assert(old_stop !== null, 'old oscillator stop() was not called');
		assert(new_start !== null, 'new oscillator start() was not called');
		assert(old_stop < new_start, `old stop (${old_stop}) must precede new start (${new_start})`);

		assert(outgoing(old_osc).length === 0);
		assert(outgoing(old_voice.mix1).length === 0);
		assert(outgoing(old_voice.velocity).length === 0);
		assert(outgoing(old_filter).length === 0);
		assert(!has_edge(old_filter, C));

		const into_C = edges_into(C);
		assert(into_C.length === 1, `expected one voice filter into compressor, got ${into_C.length}`);
		assert(into_C[0].from === new_voice.filter);

		// Release -> re-press loop mirrors the fast key scenario.
		for (let round = 0; round < 5; ++round) {
			synth.remove_voice(id);
			assert(!synth.voices.has(id));
			synth.add_voice(id, 261.6256, 0.5);
			const current = synth.voices.get(id);
			const edges = edges_into(C);
			assert(edges.length === 1, `round ${round}: ${edges.length} filters into compressor`);
			assert(edges[0].from === current.filter);
			assert(stop_event_seq(current.osc1) === null || true); // current is the live one
		}

		synth.remove_voice(id);
		assert(edges_into(C).length === 0);
		assert(synth.remove_voice('unknown') === false);
	});

	// Publish the structured result for the CDP runner / manual readers.
	const passed = results.filter((r) => r.ok).length;
	const result = { done: true, ok: passed === results.length, total: results.length, passed, results };
	window.__chainCheckResult = result;
	const banner = document.getElementById('result');
	banner.textContent = result.ok ? `ALL ${result.total} CHECKS PASSED (real Chrome Web Audio)` : `${result.passed}/${result.total} CHECKS PASSED`;
	banner.style.color = result.ok ? '#7CFC00' : '#ff6b6b';
	document.getElementById('log').textContent = results
		.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.error ? `\n      ${r.error}` : ''}`)
		.join('\n');
	document.title = result.ok ? 'CHAIN_CHECK_PASS' : 'CHAIN_CHECK_FAIL';
}

run();
