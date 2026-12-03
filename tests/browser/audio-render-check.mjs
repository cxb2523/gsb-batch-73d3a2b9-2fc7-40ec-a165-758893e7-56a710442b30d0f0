// Real-audio offline rendering verification for CometSynth.
//
// Unlike chain-check.mjs (which records the connection calls), this page renders
// the actual audio graph with OfflineAudioContext and inspects the samples that
// reach the destination. It proves the rebuilt topologies really pass signal
// (no muting) and that remove_voice removes every source (silence).
//
// Results are written into the DOM when the async renders finish; the browser
// runner reads them with --dump-dom + --virtual-time-budget.

import { CometSynth } from '../../modules/synth.mjs';

const results = [];
function check(name, condition, detail = '') {
	results.push({ name, ok: Boolean(condition), detail });
	const line = `${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`;
	console.log(line);
	const log = document.getElementById('log');
	if (log) {
		log.textContent += `${line}\n`;
	}
}

function stats(buffer) {
	const data = buffer.getChannelData(0);
	let peak = 0;
	let sum_sq = 0;
	for (let i = 0; i < data.length; ++i) {
		const v = Math.abs(data[i]);
		if (v > peak) {
			peak = v;
		}
		sum_sq += data[i] * data[i];
	}
	return { peak, rms: Math.sqrt(sum_sq / data.length), samples: data.length };
}

// Builds a fresh offline context + synth, optionally applies chain settings and
// a voice, renders, and returns the rendered buffer stats.
async function render_scenario({ setup, voice = true, duration = 0.3 } = {}) {
	const sample_rate = 44100;
	const offline = new OfflineAudioContext(2, Math.floor(sample_rate * duration), sample_rate);
	const synth = new CometSynth({ context: offline });
	if (setup) {
		await setup(synth, offline);
	}
	if (voice) {
		synth.add_voice('key_KeyA', 261.6256, 0.5);
	}
	const rendered = await offline.startRendering();
	return { synth, stats: stats(rendered), rendered };
}

function make_impulse(offline, seconds = 0.12) {
	const length = Math.floor(offline.sampleRate * seconds);
	const buffer = offline.createBuffer(2, length, offline.sampleRate);
	for (let channel = 0; channel < buffer.numberOfChannels; ++channel) {
		const data = buffer.getChannelData(channel);
		for (let i = 0; i < length; ++i) {
			// Decaying noise impulse.
			data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.5);
		}
	}
	return buffer;
}

async function main() {
	// Optional subset filter for quick runs / snapshot tooling: ?cases=123
	const only = new URLSearchParams(window.location.search).get('cases');
	const want = (id) => !only || only.includes(String(id));
	try {
		// 1. Default none/none bypass must pass real signal.
		if (want(1)) {
			const { stats: s } = await render_scenario({});
			check('audio: default bypass renders non-silent output', s.peak > 0.05, `peak=${s.peak.toFixed(3)} rms=${s.rms.toFixed(3)}`);
		}

		// 2. Distortion waveshaper path must still pass signal after rebuild.
		if (want(2)) {
			const { stats: s } = await render_scenario({
				setup: (synth) => synth.config({ waveshaper: { curve: 'distorsion', oversample: '2x' } })
			});
			check('audio: waveshaper=distorsion path renders non-silent output', s.peak > 0.05, `peak=${s.peak.toFixed(3)}`);
		}

		// 3. Convolver selected before its buffer loads (dry), then the late buffer
		//    lands and load_convolver auto-connects: rendered output must be live.
		if (want(3)) {
			const { stats: s } = await render_scenario({
				setup: async (synth, offline) => {
					synth.config({ convolver: { type: 'late_hall' } }); // buffer missing -> dry
					const impulse = make_impulse(offline);
					synth.load_convolver('late_hall', impulse); // late arrival -> auto connect
				}
			});
			check('audio: late convolver auto-connected path renders non-silent output', s.peak > 0.005, `peak=${s.peak.toFixed(4)}`);
		}

		// 4. Full chain (distortion + loaded convolver) passes signal.
		if (want(4)) {
			const { stats: s } = await render_scenario({
				setup: async (synth, offline) => {
					const impulse = make_impulse(offline, 0.2);
					synth.load_convolver('hall', impulse);
					synth.config({ convolver: { type: 'hall' } });
					synth.config({ waveshaper: { curve: 'distorsion' } });
				}
			});
			check('audio: full waveshaper+convolver chain renders non-silent output', s.peak > 0.005, `peak=${s.peak.toFixed(4)}`);
		}

		// 5. remove_voice before rendering must leave the destination silent.
		if (want(5)) {
			const sample_rate = 44100;
			const offline = new OfflineAudioContext(2, Math.floor(sample_rate * 0.3), sample_rate);
			const synth = new CometSynth({ context: offline });
			synth.add_voice('key_KeyA', 261.6256, 0.5);
			const removed = synth.remove_voice('key_KeyA');
			const rendered = await offline.startRendering();
			const s = stats(rendered);
			check('audio: after remove_voice the rendered output is silence', removed === true && s.peak === 0, `removed=${removed} peak=${s.peak}`);
		}

		// 6. Duplicate same-id add recycles the old voice; exactly one voice record
		//    remains and the graph renders signal (no overlapping double group).
		if (want(6)) {
			const sample_rate = 44100;
			const offline = new OfflineAudioContext(2, Math.floor(sample_rate * 0.3), sample_rate);
			const synth = new CometSynth({ context: offline });
			synth.add_voice('key_KeyA', 261.6256, 0.5);
			synth.add_voice('key_KeyA', 329.6276, 0.5);
			const count = synth.voices.size;
			const rendered = await offline.startRendering();
			const s = stats(rendered);
			check('audio: duplicate id leaves one voice and renders signal', count === 1 && s.peak > 0.05, `voices=${count} peak=${s.peak.toFixed(3)}`);
		}
	} catch (error) {
		check('audio: scenario runner did not throw', false, String(error && error.stack ? error.stack : error));
	}

	const passed = results.filter((r) => r.ok).length;
	const ok = passed === results.length;
	window.__audioCheckResult = { done: true, ok, total: results.length, passed, results };
	const banner = document.getElementById('result');
	banner.textContent = ok ? `ALL ${results.length} AUDIO RENDER CHECKS PASSED (real OfflineAudioContext)` : `${passed}/${results.length} AUDIO CHECKS PASSED`;
	banner.style.color = ok ? '#7CFC00' : '#ff6b6b';
	document.title = ok ? 'AUDIO_CHECK_PASS' : 'AUDIO_CHECK_FAIL';
}

main();
