// Local, dependency-free verification for the CometSynth connection and voice
// lifecycle fixes. Run with:  node --test
//
// Covers:
//   A1 - waveshaper / convolver chain switches always leave exactly one path
//   A2 - late convolver buffer loading auto-connects when still selected
//   A3 - add_voice with a duplicate id fully recycles the old voice first
//   A4 - remove_voice stops/disconnects every oscillator, gain and filter
//
// The suite uses tests/audio-mock.mjs, a recorded Web Audio graph mock, so it
// runs anywhere Node >= 20 is available (no browser, no network, no deps).

import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
	MockAudioContext,
	MockAudioBuffer,
	MockPeriodicWave,
	installMockWebAudio,
	out_edges,
	in_edges,
	edge_exists,
	chain_path,
	chain_internal_edges
} from './audio-mock.mjs';

// The synth module references Web Audio constructors as globals; install the
// mock constructors before any test instantiates CometSynth.
installMockWebAudio();

const { CometSynth } = await import('../modules/synth.mjs');

function create_synth() {
	const context = new MockAudioContext();
	const synth = new CometSynth({ context });
	return { context, synth };
}

function assert_path(synth, expected) {
	const actual = chain_path(synth);
	assert.deepEqual(actual, expected, `chain path mismatch: expected ${expected.join(' -> ')}, got ${actual.join(' -> ')}`);
	// Every internal chain edge must belong to the single walked path.
	const internal = chain_internal_edges(synth);
	assert.equal(
		internal.length,
		expected.length - 1,
		`expected exactly ${expected.length - 1} chain-internal edges, found ${internal.length}: ` +
			internal.map((e) => `${synth.nodes && Object.keys(synth.nodes).find((k) => synth.nodes[k] === e.from)}->${Object.keys(synth.nodes).find((k) => synth.nodes[k] === e.to)}`).join(', ')
	);
}

describe('effect chain: single repeatable path', () => {
	let context;
	let synth;

	beforeEach(() => {
		({ context, synth } = create_synth());
	});

	test('constructor defaults to the none/none direct bypass C -> E -> A', () => {
		assert_path(synth, ['compressor', 'envelope', 'analyser']);
		assert.ok(edge_exists(context, synth.nodes.analyser, context.destination));
		// Waveshaper and convolver are completely out of the path.
		assert.equal(out_edges(context, synth.nodes.waveshaper).length, 0);
		assert.equal(out_edges(context, synth.nodes.convolver).length, 0);
	});

	test('waveshaper none -> distorsion -> none is repeatable and never leaves a parallel bypass (A1)', () => {
		const C = synth.nodes.compressor;
		const W = synth.nodes.waveshaper;
		const E = synth.nodes.envelope;
		const A = synth.nodes.analyser;

		// Enable distortion: full serial path.
		synth.config({ waveshaper: { curve: 'distorsion' } });
		assert_path(synth, ['compressor', 'waveshaper', 'envelope', 'analyser']);
		assert.ok(edge_exists(context, C, W));
		assert.ok(edge_exists(context, W, E));
		assert.ok(edge_exists(context, E, A));
		assert.equal(edge_exists(context, C, E), false, 'stale direct compressor->envelope bypass must be removed');
		assert.ok(W.curve instanceof Float32Array && W.curve.length === 44100);
		assert.equal(W.oversample, 'none');

		// Changing only oversample rebuilds the same single path.
		synth.config({ waveshaper: { oversample: '4x' } });
		assert_path(synth, ['compressor', 'waveshaper', 'envelope', 'analyser']);
		assert.equal(W.oversample, '4x');
		assert.equal(out_edges(context, C).length, 1);
		assert.equal(out_edges(context, W).length, 1);
		assert.equal(out_edges(context, E).length, 1);

		// Back to none: direct bypass restored, waveshaper isolated and cleared.
		synth.config({ waveshaper: { curve: 'none' } });
		assert_path(synth, ['compressor', 'envelope', 'analyser']);
		assert.ok(edge_exists(context, C, E));
		assert.equal(edge_exists(context, C, W), false);
		assert.equal(out_edges(context, W).length, 0);
		assert.equal(W.curve, null);

		// Repeat the whole toggle cycle several times: topology stays exact.
		for (let cycle = 0; cycle < 4; ++cycle) {
			synth.config({ waveshaper: { curve: 'distorsion', oversample: '2x' } });
			assert_path(synth, ['compressor', 'waveshaper', 'envelope', 'analyser']);
			assert.equal(W.oversample, '2x');
			const edges_after_build = chain_internal_edges(synth).length;
			// Rebuilding in place must be idempotent.
			synth.rebuild_chain();
			synth.rebuild_chain();
			assert.equal(chain_internal_edges(synth).length, edges_after_build);
			assert_path(synth, ['compressor', 'waveshaper', 'envelope', 'analyser']);

			synth.config({ waveshaper: { curve: 'none' } });
			assert_path(synth, ['compressor', 'envelope', 'analyser']);
		}
	});

	test('convolver switches between loaded types keep one wet path and swap the buffer', () => {
		const hall = new MockAudioBuffer({ length: 2048 });
		const echo = new MockAudioBuffer({ length: 4096 });
		synth.load_convolver('hall', hall);
		synth.load_convolver('echo', echo);

		// Loading buffers while the selection is still none must not route through V.
		assert_path(synth, ['compressor', 'envelope', 'analyser']);

		synth.config({ convolver: { type: 'hall' } });
		assert_path(synth, ['compressor', 'envelope', 'convolver', 'analyser']);
		assert.equal(synth.nodes.convolver.buffer, hall);
		assert.equal(edge_exists(context, synth.nodes.envelope, synth.nodes.convolver), true);
		assert.equal(edge_exists(context, synth.nodes.convolver, synth.nodes.analyser), true);
		assert.equal(edge_exists(context, synth.nodes.envelope, synth.nodes.analyser), false, 'dry envelope->analyser link must be torn down');

		// Switch to another loaded impulse: same single path, buffer swapped, no duplicate edges.
		synth.config({ convolver: { type: 'echo' } });
		assert_path(synth, ['compressor', 'envelope', 'convolver', 'analyser']);
		assert.equal(synth.nodes.convolver.buffer, echo);
		assert.equal(out_edges(context, synth.nodes.envelope).length, 1);
		assert.equal(out_edges(context, synth.nodes.convolver).length, 1);

		// Back to none returns to the dry bypass and isolates the convolver.
		synth.config({ convolver: { type: 'none' } });
		assert_path(synth, ['compressor', 'envelope', 'analyser']);
		assert.equal(out_edges(context, synth.nodes.convolver).length, 0);
		assert.equal(synth.nodes.convolver.buffer, null);
	});

	test('waveshaper and convolver compose into one full chain and collapse independently', () => {
		const hall = new MockAudioBuffer();
		synth.load_convolver('hall', hall);
		synth.config({ convolver: { type: 'hall' } });
		assert_path(synth, ['compressor', 'envelope', 'convolver', 'analyser']);

		synth.config({ waveshaper: { curve: 'distorsion' } });
		assert_path(synth, ['compressor', 'waveshaper', 'envelope', 'convolver', 'analyser']);
		assert.equal(chain_internal_edges(synth).length, 4);

		// Removing only the waveshaper keeps the convolver path.
		synth.config({ waveshaper: { curve: 'none' } });
		assert_path(synth, ['compressor', 'envelope', 'convolver', 'analyser']);
		assert.equal(edge_exists(context, synth.nodes.compressor, synth.nodes.envelope), true);

		// Re-add waveshaper then remove only the convolver.
		synth.config({ waveshaper: { curve: 'distorsion' } });
		assert_path(synth, ['compressor', 'waveshaper', 'envelope', 'convolver', 'analyser']);
		synth.config({ convolver: { type: 'none' } });
		assert_path(synth, ['compressor', 'waveshaper', 'envelope', 'analyser']);

		// Both off -> plain direct chain.
		synth.config({ waveshaper: { curve: 'none' } });
		assert_path(synth, ['compressor', 'envelope', 'analyser']);
	});

	test('chain rebuilds never disconnect active voice -> compressor inputs', () => {
		synth.add_voice('key_KeyA', 261.6256, 0.5);
		const filter = synth.voices.get('key_KeyA').filter;
		assert.ok(edge_exists(context, filter, synth.nodes.compressor));

		synth.config({ waveshaper: { curve: 'distorsion' } });
		synth.config({ convolver: { type: 'none' } });
		synth.config({ waveshaper: { curve: 'none' } });
		synth.config({ convolver: { type: 'none' } });

		assert_path(synth, ['compressor', 'envelope', 'analyser']);
		assert.ok(edge_exists(context, filter, synth.nodes.compressor), 'voice filter must stay connected to compressor across chain rebuilds');
		assert.equal(in_edges(context, synth.nodes.compressor).filter((e) => e.from === filter).length, 1);
	});
});

describe('convolver late buffer loading (A2)', () => {
	test('unloaded selection stays dry; load_convolver auto-connects while still selected', () => {
		const { context, synth } = create_synth();

		// User/program selects "spring" while its fetch/decode has not finished.
		synth.config({ convolver: { type: 'spring' } });
		assert.equal(synth.settings.convolver.type, 'spring');
		assert.equal(synth.convolvers.has('spring'), false);

		// Must NOT establish the convolver connection yet: dry bypass only.
		assert_path(synth, ['compressor', 'envelope', 'analyser']);
		assert.equal(edge_exists(context, synth.nodes.envelope, synth.nodes.convolver), false);
		assert.equal(edge_exists(context, synth.nodes.convolver, synth.nodes.analyser), false);
		assert.equal(synth.nodes.convolver.buffer, null);

		// Async fetch + decode completes and main.mjs calls load_convolver.
		const spring_buffer = new MockAudioBuffer({ length: 88200 });
		synth.load_convolver('spring', spring_buffer);

		// The type is still the current selection -> chain is automatically completed.
		assert_path(synth, ['compressor', 'envelope', 'convolver', 'analyser']);
		assert.equal(synth.nodes.convolver.buffer, spring_buffer);
		assert.ok(edge_exists(context, synth.nodes.envelope, synth.nodes.convolver));
		assert.ok(edge_exists(context, synth.nodes.convolver, synth.nodes.analyser));
		// The old dry link must not remain parallel.
		assert.equal(edge_exists(context, synth.nodes.envelope, synth.nodes.analyser), false);
		assert.equal(out_edges(context, synth.nodes.envelope).length, 1);
	});

	test('a late load of another impulse does not hijack the active selection', () => {
		const { context, synth } = create_synth();
		const hall = new MockAudioBuffer();
		synth.load_convolver('hall', hall);
		synth.config({ convolver: { type: 'hall' } });
		assert_path(synth, ['compressor', 'envelope', 'convolver', 'analyser']);

		const echo = new MockAudioBuffer();
		synth.load_convolver('echo', echo); // echo finishes later, hall still selected
		assert_path(synth, ['compressor', 'envelope', 'convolver', 'analyser']);
		assert.equal(synth.nodes.convolver.buffer, hall);
		assert.equal(out_edges(context, synth.nodes.convolver).length, 1);
	});

	test('selection changed away before the buffer lands stays on bypass', () => {
		const { context, synth } = create_synth();
		synth.config({ convolver: { type: 'telephone' } });
		assert_path(synth, ['compressor', 'envelope', 'analyser']);

		// User switches back to none before telephone loads.
		synth.config({ convolver: { type: 'none' } });
		const telephone = new MockAudioBuffer();
		synth.load_convolver('telephone', telephone);
		assert_path(synth, ['compressor', 'envelope', 'analyser']);
		assert.equal(edge_exists(context, synth.nodes.envelope, synth.nodes.convolver), false);

		// Selecting the now-loaded type connects immediately.
		synth.config({ convolver: { type: 'telephone' } });
		assert_path(synth, ['compressor', 'envelope', 'convolver', 'analyser']);
		assert.equal(synth.nodes.convolver.buffer, telephone);
	});
});

describe('voice lifecycle (A3 / A4)', () => {
	test('add_voice wires oscillator(s), gains and filter into the compressor', () => {
		const { context, synth } = create_synth();
		synth.config({ osc2: { type: 'sine' } });
		const id = synth.add_voice('key_KeyA', 261.6256, 0.5);

		assert.equal(id, 'key_KeyA');
		assert.equal(synth.voices.size, 1);
		const voice = synth.voices.get(id);
		assert.ok(voice.osc1 && voice.osc2 && voice.mix1 && voice.mix2 && voice.velocity && voice.filter);
		assert.equal(voice.osc1.started, true);
		assert.equal(voice.osc2.started, true);

		assert.ok(edge_exists(context, voice.osc1, voice.mix1));
		assert.ok(edge_exists(context, voice.mix1, voice.velocity));
		assert.ok(edge_exists(context, voice.osc2, voice.mix2));
		assert.ok(edge_exists(context, voice.mix2, voice.velocity));
		assert.ok(edge_exists(context, voice.velocity, voice.filter));
		assert.ok(edge_exists(context, voice.filter, synth.nodes.compressor));

		const voice_filters_into_c = in_edges(context, synth.nodes.compressor).filter((e) => e.from === voice.filter);
		assert.equal(voice_filters_into_c.length, 1);
	});

	test('duplicate add_voice recycles the old voice completely BEFORE creating the new one (A3)', () => {
		const { context, synth } = create_synth();
		const id = 'key_KeyA';
		synth.add_voice(id, 261.6256, 0.5);
		const old_voice = synth.voices.get(id);
		const old_osc = old_voice.osc1;
		const old_filter = old_voice.filter;
		const old_stop_event = context.eventLog.find((e) => e.node === old_osc && e.type === 'stop');
		assert.ok(old_stop_event === undefined, 'old oscillator should not be stopped before the duplicate add');

		// Simulate the fast release/re-press path where add is invoked for the
		// same control id while the previous voice record is still present.
		synth.add_voice(id, 329.6276, 0.6);

		assert.equal(synth.voices.size, 1);
		const new_voice = synth.voices.get(id);
		assert.notEqual(new_voice, old_voice);
		assert.notEqual(new_voice.osc1, old_osc);

		// Old oscillator was stopped and disconnected...
		assert.equal(old_osc.stopped, true);
		assert.ok(old_osc.calls.some((call) => call.method === 'stop'));
		assert.equal(out_edges(context, old_osc).length, 0);
		// ...and every old gain/filter node is disconnected.
		for (const node of [old_voice.mix1, old_voice.velocity, old_voice.filter]) {
			assert.equal(out_edges(context, node).length, 0, 'old voice node must have no outgoing edges');
		}
		assert.equal(edge_exists(context, old_filter, synth.nodes.compressor), false);

		// The replacement is running and forms exactly one voice chain.
		assert.equal(new_voice.osc1.started, true);
		assert.equal(new_voice.osc1.stopped, false);
		assert.ok(edge_exists(context, new_voice.filter, synth.nodes.compressor));
		const filter_edges = in_edges(context, synth.nodes.compressor).filter(
			(e) => e.from === new_voice.filter || e.from === old_filter
		);
		assert.equal(filter_edges.length, 1, 'only the replacement filter may feed the compressor');

		// Ordering guarantee: old stop happens before new oscillator start.
		const old_stop_seq = context.eventLog.find((e) => e.node === old_osc && e.type === 'stop').seq;
		const new_start_seq = context.eventLog.find((e) => e.node === new_voice.osc1 && e.type === 'start').seq;
		assert.ok(old_stop_seq < new_start_seq, `expected old stop (${old_stop_seq}) before new start (${new_start_seq})`);
	});

	test('release then re-press the same key repeatedly leaves exactly one voice', () => {
		const { context, synth } = create_synth();
		const id = 'key_KeyA';

		for (let round = 0; round < 6; ++round) {
			synth.add_voice(id, 261.6256, 0.5);
			const first = synth.voices.get(id);
			assert.equal(synth.voices.size, 1);

			const removed = synth.remove_voice(id); // keyup
			assert.equal(removed, true);
			assert.equal(synth.voices.has(id), false);
			assert.equal(first.osc1.stopped, true);
			assert.equal(out_edges(context, first.filter).length, 0);

			synth.add_voice(id, 261.6256, 0.5); // rapid keydown again
			assert.equal(synth.voices.size, 1);
			const current = synth.voices.get(id);
			assert.equal(current.osc1.stopped, false);
			// Exactly one voice filter -> compressor edge (oscillator/mix/velocity
			// edges are internal to the voice and do not target the compressor).
			const compressor_in = in_edges(context, synth.nodes.compressor);
			assert.equal(compressor_in.length, 1, `round ${round}: expected one voice into compressor, got ${compressor_in.length}`);
			assert.equal(compressor_in[0].from, current.filter);
		}
	});

	test('remove_voice releases all oscillator/gain/filter nodes and deletes the id (A4)', () => {
		const { context, synth } = create_synth();
		synth.config({ osc2: { type: 'sawtooth' } });
		synth.add_voice('midi_49', 440, 0.8);
		const voice = synth.voices.get('midi_49');
		const all_nodes = [voice.osc1, voice.osc2, voice.mix1, voice.mix2, voice.velocity, voice.filter];

		const result = synth.remove_voice('midi_49');
		assert.equal(result, true);
		assert.equal(synth.voices.has('midi_49'), false);

		assert.equal(voice.osc1.stopped, true);
		assert.equal(voice.osc2.stopped, true);
		for (const node of all_nodes) {
			assert.equal(out_edges(context, node).length, 0, 'every voice node must be disconnected');
		}
		assert.equal(in_edges(context, synth.nodes.compressor).length, 0);

		// Removing an unknown id is a safe no-op.
		assert.equal(synth.remove_voice('does_not_exist'), false);
	});

	test('different control ids coexist and removing one leaves the others intact', () => {
		const { context, synth } = create_synth();
		synth.add_voice('key_KeyA', 261.6, 0.5);
		synth.add_voice('pointer_1', 440, 0.9, 2000);
		synth.add_voice('midi_40', 329.6, 0.7);
		assert.equal(synth.voices.size, 3);
		assert.equal(in_edges(context, synth.nodes.compressor).length, 3);

		synth.remove_voice('key_KeyA');
		assert.equal(synth.voices.size, 2);
		const remaining = ['pointer_1', 'midi_40'].map((id) => synth.voices.get(id).filter);
		const compressor_in = in_edges(context, synth.nodes.compressor);
		assert.equal(compressor_in.length, 2);
		for (const filter of remaining) {
			assert.ok(compressor_in.some((edge) => edge.from === filter));
		}
		// The shared effect chain is still the default direct path.
		assert_path(synth, ['compressor', 'envelope', 'analyser']);
	});

	test('update_voice applies frequency/velocity/filter changes and ignores unknown ids', () => {
		const { synth } = create_synth();
		synth.add_voice('key_KeyA', 440, 0.5, 1000);
		const voice = synth.voices.get('key_KeyA');
		synth.update_voice('key_KeyA', 880, 0.25, 4000);
		assert.equal(voice.osc1.frequency.value, 880);
		assert.equal(voice.velocity.gain.value, 0.25);
		assert.equal(voice.filter.frequency.value, 4000);
		assert.doesNotThrow(() => synth.update_voice('missing', 1, 1, 1));
		assert.doesNotThrow(() => synth.remove_voice('missing'));
	});

	test('loaded wavetables produce custom periodic-wave oscillators', () => {
		const { context, synth } = create_synth();
		const real = new Float32Array([0, 1, 0.5, 0]);
		const imag = new Float32Array([0, 0, 0.2, 0]);
		synth.load_wave('my_wave', { real: Array.from(real), imag: Array.from(imag) });
		synth.config({ osc1: { type: 'my_wave' } });
		synth.add_voice('key_KeyA', 440, 0.5);
		const osc = synth.voices.get('key_KeyA').osc1;
		assert.equal(osc.type, 'custom');
		assert.ok(osc.periodicWave instanceof MockPeriodicWave);
	});

	test('dispose removes all voices', () => {
		const { synth } = create_synth();
		synth.add_voice('a', 440, 0.5);
		synth.add_voice('b', 440, 0.5);
		synth.dispose();
		assert.equal(synth.voices.size, 0);
	});
});
