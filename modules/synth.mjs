class CometSynth {
	constructor(options = {}) {
		const t = this;
		t.options = options;
		// The AudioContext can be injected (e.g. by tests with a mock context).
		// In the browser the default is the global window.AudioContext.
		t.context = options.context || CometSynth.create_audio_context(options.AudioContext);
		t.voices = new Map();
		t.waves = new Map();
		t.convolvers = new Map();

		t.settings = {};
		t.default_settings = {
			osc1: {
				type: 'sawtooth',
				frequency: 440,
				detune: 0,
				mix: 1
			},
			osc2: {
				type: 'none',
				frequency: 440,
				detune: 0,
				mix: 1
			},
			filter: {
				type: 'lowpass',
				Q: 1,
				detune: 0,
				frequency: t.context.sampleRate / 2, // 350
				gain: 0
			},
			compressor: {
				threshold: -24,
				knee: 30,
				ratio: 12,
				attack: 0.003,
				release: 0.25
			},
			waveshaper: {
				curve: 'none',
				oversample: 'none'
			},
			envelope: {
				attack: 0,
				release: 0
			},
			convolver: {
				type: 'none'
			},
			analyser: {
				fftSize: 512,
				smoothingTimeConstant: 0.8,
				minDecibels: -100,
				maxDecibels: -30
			}
		};

		t.nodes = {};
		t.nodes.compressor = new DynamicsCompressorNode(t.context);
		t.nodes.waveshaper = new WaveShaperNode(t.context);
		t.nodes.envelope = new GainNode(t.context);
		t.nodes.convolver = new ConvolverNode(t.context);
		t.nodes.analyser = new AnalyserNode(t.context);

		t.nodes.analyser.connect(t.context.destination);

		t.config(t.default_settings);
	}

	static create_audio_context(AudioContextCtor) {
		const Ctor =
			AudioContextCtor ||
			(typeof window !== 'undefined' && window.AudioContext) ||
			globalThis.AudioContext ||
			globalThis.webkitAudioContext;
		if (!Ctor) {
			throw new Error('CometSynth: Web Audio AudioContext is not available in this environment');
		}
		return new Ctor();
	}

	// Builds the distortion transfer curve used by the "distorsion" waveshaper.
	// Kept as a pure static helper so the curve is identical on every rebuild.
	static make_distorsion_curve(amount = 50) {
		const k = typeof amount === 'number' ? amount : 50;
		const n_samples = 44100;
		const curve = new Float32Array(n_samples);
		const deg = Math.PI / 180;
		for (let i = 0; i < n_samples; ++i) {
			const x = (i * 2) / n_samples - 1;
			curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
		}
		return curve;
	}

	config(settings) {
		const t = this;
		Object.entries(settings).forEach(([category_key, category_settings]) => {
			if (!t.settings[category_key]) {
				t.settings[category_key] = {};
			}
			Object.entries(category_settings).forEach(([setting_key, value]) => {
				t.settings[category_key][setting_key] = value;
			});
		});

		if (settings.osc1 || settings.osc2 || settings.filter) {
			t.voices.forEach((voice) => {
				// OSC 1
				if (settings.osc1 && voice.osc1) {
					voice.osc1.detune.value = t.settings.osc1.detune;
					voice.mix1.gain.value = t.settings.osc1.mix;
				}
				// OSC 2
				if (settings.osc2 && voice.osc2) {
					voice.osc2.detune.value = t.settings.osc2.detune;
					voice.mix2.gain.value = t.settings.osc2.mix;
				}
				// FILTER
				if (settings.filter && voice.filter) {
					voice.filter.type = t.settings.filter.type;
					voice.filter.Q.value = t.settings.filter.Q;
					voice.filter.detune.value = t.settings.filter.detune;
					voice.filter.frequency.value = t.settings.filter.frequency;
					voice.filter.gain.value = t.settings.filter.gain;
				}
			});
		}

		// WAVESHAPER / CONVOLVER
		// Both stages live in the same serial chain, so any change to either
		// one rebuilds the whole chain through the single repeatable path below.
		if (settings.waveshaper || settings.convolver) {
			t.rebuild_chain();
		}

		// COMPRESSOR
		if (settings.compressor) {
			t.nodes.compressor.threshold.value = t.settings.compressor.threshold;
			t.nodes.compressor.knee.value = t.settings.compressor.knee;
			t.nodes.compressor.ratio.value = t.settings.compressor.ratio;
			t.nodes.compressor.attack.value = t.settings.compressor.attack;
			t.nodes.compressor.release.value = t.settings.compressor.release;
		}

		// ENVELOPE
		if (settings.envelope) {
			// TODO
			t.nodes.envelope.gain.value = 1;
		}

		// ANALYSER
		if (settings.analyser) {
			t.nodes.analyser.fftSize = t.settings.analyser.fftSize;
			t.nodes.analyser.smoothingTimeConstant = t.settings.analyser.smoothingTimeConstant;
			t.nodes.analyser.minDecibels = t.settings.analyser.minDecibels;
			t.nodes.analyser.maxDecibels = t.settings.analyser.maxDecibels;
		}
	}

	// The one and only effect-chain topology.
	//
	// Desired serial path (disabled stages are bypassed with a direct link):
	//
	//   compressor -> [waveshaper] -> envelope -> [convolver] -> analyser -> destination
	//
	// Every call first disconnects ALL outgoing connections of the chain nodes,
	// then recreates exactly the edges required by the current settings. This is
	// idempotent and repeatable: calling it N times yields the same graph.
	// Voice nodes connect INTO the compressor, so tearing down the chain nodes'
	// outgoing edges never touches a voice -> compressor connection.
	rebuild_chain() {
		const t = this;
		const { compressor, waveshaper, envelope, convolver, analyser } = t.nodes;

		// 1. Tear down the previous group of chain connections completely.
		//    disconnect() with no arguments removes every outgoing connection of
		//    the node (including stale bypass/effect links left by older code).
		compressor.disconnect();
		waveshaper.disconnect();
		envelope.disconnect();
		convolver.disconnect();

		// 2. Waveshaper stage.
		const waveshaper_settings = t.settings.waveshaper || {};
		const waveshaper_active = waveshaper_settings.curve && waveshaper_settings.curve !== 'none';
		if (waveshaper_active) {
			if (waveshaper_settings.curve === 'distorsion') {
				waveshaper.curve = CometSynth.make_distorsion_curve(100);
			}
			waveshaper.oversample = waveshaper_settings.oversample || 'none';
			compressor.connect(waveshaper);
			waveshaper.connect(envelope);
		} else {
			// none -> straight compressor -> envelope bypass.
			waveshaper.curve = null;
			waveshaper.oversample = 'none';
			compressor.connect(envelope);
		}

		// 3. Convolver stage. Only wire the convolver in when the selected type
		//    actually has a decoded buffer; otherwise stay on the dry bypass.
		//    load_convolver() calls rebuild_chain() again once a late buffer lands.
		const convolver_settings = t.settings.convolver || {};
		const convolver_buffer =
			convolver_settings.type && convolver_settings.type !== 'none'
				? t.convolvers.get(convolver_settings.type)
				: undefined;
		if (convolver_buffer) {
			convolver.buffer = convolver_buffer;
			envelope.connect(convolver);
			convolver.connect(analyser);
		} else {
			// none, or the chosen impulse response is still loading -> dry path.
			convolver.buffer = null;
			envelope.connect(analyser);
		}
	}

	add_voice(voice_id, frequency, velocity, filter_frequency) {
		const t = this;
		const id = voice_id || `voice_${Date.now()}`;

		// Recycle any previous voice with the same control id BEFORE creating the
		// replacement. This guarantees a fast release/re-press (or a duplicated
		// add_voice call) can never leave two overlapping oscillator groups.
		if (t.voices.has(id)) {
			t.remove_voice(id);
		}

		const settings = t.settings;
		const voice = {
			id
		};

		// OSCILLATOR 1
		if (settings.osc1.type !== 'none') {
			const options = {};
			if (t.waves.has(settings.osc1.type)) {
				options.type = 'custom';
				options.periodicWave = t.waves.get(settings.osc1.type);
			} else {
				options.type = settings.osc1.type;
			}
			options.frequency = frequency || settings.osc1.frequency;
			options.detune = settings.osc1.detune;
			voice.osc1 = new OscillatorNode(t.context, options);
			voice.osc1.start(0);
			voice.mix1 = new GainNode(t.context, { gain: settings.osc1.mix });
		}

		// OSCILLATOR 2
		if (settings.osc2.type !== 'none') {
			const options = {};
			if (t.waves.has(settings.osc2.type)) {
				options.periodicWave = t.waves.get(settings.osc2.type);
			} else {
				options.type = settings.osc2.type;
			}
			options.frequency = frequency || settings.osc2.frequency;
			options.detune = settings.osc2.detune;
			voice.osc2 = new OscillatorNode(t.context, options);
			voice.osc2.start(0);
			voice.mix2 = new GainNode(t.context, { gain: settings.osc2.mix });
		}

		// VELOCITY GAIN
		voice.velocity = new GainNode(t.context, { gain: velocity || 1 });

		// FILTER
		voice.filter = new BiquadFilterNode(t.context, {
			type: settings.filter.type,
			Q: settings.filter.Q,
			detune: settings.filter.detune,
			frequency: Math.min(filter_frequency || settings.filter.frequency, t.context.sampleRate / 2),
			gain: settings.filter.gain
		});

		// CONNECTIONS
		if (voice.osc1) {
			voice.osc1.connect(voice.mix1);
			voice.mix1.connect(voice.velocity);
		}
		if (voice.osc2) {
			voice.osc2.connect(voice.mix2);
			voice.mix2.connect(voice.velocity);
		}
		voice.velocity.connect(voice.filter);
		voice.filter.connect(t.nodes.compressor);

		// COLLECTION
		t.voices.set(id, voice);
		return id;
	}

	update_voice(voice_id, frequency, velocity, filter_frequency) {
		const t = this;
		if (t.voices.has(voice_id)) {
			const voice = t.voices.get(voice_id);
			if (frequency !== null && frequency !== undefined) {
				if (voice.osc1) {
					voice.osc1.frequency.value = frequency;
				}
				if (voice.osc2) {
					voice.osc2.frequency.value = frequency;
				}
			}
			if (velocity !== null && velocity !== undefined) {
				voice.velocity.gain.value = velocity;
			}
			if (filter_frequency !== null && filter_frequency !== undefined) {
				voice.filter.frequency.value = Math.min(filter_frequency, t.context.sampleRate / 2);
			}
		}
	}

	remove_voice(voice_id) {
		const t = this;
		const voice = t.voices.get(voice_id);
		if (!voice) {
			return false;
		}

		// Stop every source oscillator first (immediate stop; a source that was
		// never started or already stopped must not make teardown throw).
		const oscillators = [voice.osc1, voice.osc2].filter(Boolean);
		for (const oscillator of oscillators) {
			try {
				oscillator.stop();
			} catch (_) {
				// The oscillator may already be stopped; teardown must continue.
			}
			try {
				oscillator.disconnect();
			} catch (_) {
				// Already disconnected; nothing else to do.
			}
		}

		// Disconnect every gain and filter node belonging to the voice, so no
		// voice graph (mix gains, velocity gain, filter) can keep feeding the
		// shared compressor after release.
		const voice_nodes = [voice.mix1, voice.mix2, voice.velocity, voice.filter].filter(Boolean);
		for (const node of voice_nodes) {
			try {
				node.disconnect();
			} catch (_) {
				// Already disconnected; nothing else to do.
			}
		}

		t.voices.delete(voice_id);
		return true;
	}

	// Stops and disconnects all voices (useful for page teardown / tests).
	dispose() {
		const t = this;
		for (const voice_id of Array.from(t.voices.keys())) {
			t.remove_voice(voice_id);
		}
		if (typeof t.context.close === 'function') {
			return t.context.close();
		}
		return undefined;
	}

	load_wave(name, wave_table) {
		const t = this;
		const wave = new PeriodicWave(t.context, {
			real: new Float32Array(wave_table.real),
			imag: new Float32Array(wave_table.imag)
		});
		t.waves.set(name, wave);
	}

	load_convolver(name, buffer) {
		const t = this;
		t.convolvers.set(name, buffer);
		// Impulse responses are fetched/decoded asynchronously and may land after
		// the type was selected. Rebuild the chain; if `name` is still the
		// current selection its buffer now exists and the convolver is wired in,
		// otherwise the current topology is rebuilt unchanged.
		t.rebuild_chain();
	}
}

export { CometSynth };
