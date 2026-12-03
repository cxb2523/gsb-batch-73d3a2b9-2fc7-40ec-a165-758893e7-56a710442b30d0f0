//
// VoiceManager - creates, allocates and recycles polyphonic Voice units.
//
// All input paths (mouse keyboard and physical keyboard) call noteOn /
// noteOff here, so there is exactly one allocation policy for the whole UI.
//
// Allocation rules:
//  * A note already held re-triggers its existing voice (key auto-repeat).
//  * A released voice is returned to the pool and reused for the next note.
//  * New voices are created up to maxVoices.
//  * When every voice is active and a new note arrives, the oldest held
//    note (FIFO) is evicted: its voice is silenced immediately and recycled
//    for the new note. The evicted note's later key-up is a no-op, so it
//    can never release the voice now owned by the newer note.
//
// Global modulation mode changes are pushed to every created voice (active
// and pooled), and noteOn always applies the current modes to a voice, so
// voices never stay on a stale modulation source and newly pressed notes
// follow the current mode.
//

import { Voice, VoiceNoteRequest } from './voice';
import { ModType } from './mod-type';
import {
  DEFAULT_MAX_VOICES,
  OscillatorConfig,
  EnvelopeConfig,
  FilterConfig
} from './synth-config';

/** Per-note parameters supplied by the engine; modes come from the manager. */
export interface NoteStart {
  frequencies: [number, number, number];
  oscillators: [OscillatorConfig, OscillatorConfig, OscillatorConfig];
  envelope: EnvelopeConfig;
  filter: FilterConfig;
}

export interface VoiceManagerOptions {
  /** Hard cap on simultaneously existing/active voices. */
  maxVoices?: number;
  /** Shared global LFO output connected to every voice. */
  lfoOutput?: AudioNode;
  /** Master bus node every voice VCA connects to (defaults to destination). */
  output?: AudioNode;
  /** Called after a voice is evicted to make room for a new note. */
  onEvict?: (note: number, voice: Voice) => void;
}

export class VoiceManager {
  readonly maxVoices: number;

  /** Current global VCA gating mode, applied to all voices. */
  ampPatch: ModType = ModType.gate;
  /** Current global filter modulation mode, applied to all voices. */
  filterPatch: ModType = ModType.none;

  /** Notes evicted so far, in eviction order (oldest first). */
  readonly evictionLog: number[] = [];

  private readonly context: AudioContext;
  private readonly lfoOutput?: AudioNode;
  private readonly output?: AudioNode;
  private readonly onEvict?: (note: number, voice: Voice) => void;

  /** All voice units ever created (the recyclable pool). */
  private readonly pool: Voice[] = [];
  /** Currently held note -> the voice assigned to it. */
  private readonly active = new Map<number, Voice>();
  /** Held notes in note-on order; index 0 is the oldest. */
  private readonly order: number[] = [];

  constructor(context: AudioContext, options: VoiceManagerOptions = {}) {
    this.context = context;
    this.maxVoices = Math.max(
      1,
      Math.floor(options.maxVoices !== undefined ? options.maxVoices : DEFAULT_MAX_VOICES)
    );
    this.lfoOutput = options.lfoOutput;
    this.output = options.output;
    this.onEvict = options.onEvict;
  }

  /** Number of currently held (active) notes. */
  get activeVoiceCount(): number {
    return this.active.size;
  }

  /** Number of voice units created so far (pool size, <= maxVoices). */
  get createdVoiceCount(): number {
    return this.pool.length;
  }

  /** Held notes in FIFO order. */
  getActiveNotes(): number[] {
    return [...this.order];
  }

  /** The voice currently sounding for a note, or undefined. */
  getVoice(note: number): Voice | undefined {
    return this.active.get(note);
  }

  /** All currently active voices in FIFO note order. */
  getActiveVoices(): Voice[] {
    const voices: Voice[] = [];
    for (const note of this.order) {
      const voice = this.active.get(note);
      if (voice) {
        voices.push(voice);
      }
    }
    return voices;
  }

  /** Every created voice, including idle pooled units. */
  getAllVoices(): readonly Voice[] {
    return this.pool;
  }

  /**
   * Start (or retrigger) a note. This is the single entry point used by both
   * the on-screen keyboard and the physical keyboard.
   */
  noteOn(note: number, start: NoteStart): Voice {
    this.resume();

    const existing = this.active.get(note);
    if (existing) {
      // Key auto-repeat / duplicate press: retrigger the same independent
      // voice instead of allocating a second one for the same note.
      existing.noteOn(this.buildRequest(note, start));
      return existing;
    }

    const voice = this.acquireVoice(note);
    this.active.set(note, voice);
    this.order.push(note);
    voice.noteOn(this.buildRequest(note, start));
    return voice;
  }

  /**
   * Release the voice assigned to a note. Only that voice is released;
   * every other held note keeps sounding. A release for a note that was
   * already evicted (its voice recycled) is a safe no-op.
   */
  noteOff(note: number): void {
    const voice = this.active.get(note);
    if (!voice) {
      return;
    }
    voice.noteOff();
    this.active.delete(note);
    const index = this.order.indexOf(note);
    if (index >= 0) {
      this.order.splice(index, 1);
    }
  }

  /** Release every held note (used by panic / teardown). */
  allNotesOff(): void {
    for (const note of [...this.order]) {
      this.noteOff(note);
    }
  }

  /**
   * Switch the VCA gate/EG mode on every voice (active and pooled) and
   * remember it for voices created later. No voice keeps the old source
   * attached because Voice.applyAmpPatch detaches both candidates first.
   */
  setAmpPatch(mode: ModType): void {
    if (mode !== ModType.gate && mode !== ModType.eg) {
      return;
    }
    this.ampPatch = mode;
    for (const voice of this.pool) {
      voice.applyAmpPatch(mode);
    }
  }

  /** Switch the filter modulation mode (none/eg/lfo) on every voice. */
  setFilterPatch(mode: ModType): void {
    if (mode !== ModType.none && mode !== ModType.eg && mode !== ModType.lfo) {
      return;
    }
    this.filterPatch = mode;
    for (const voice of this.pool) {
      voice.applyFilterPatch(mode);
    }
  }

  /** Push an oscillator section config update to every created voice. */
  applyOscillatorConfig(index: number, config: NoteStart['oscillators'][number]): void {
    for (const voice of this.pool) {
      voice.applyOscConfig(index, config);
    }
  }

  /** Push ADSR panel values to every created voice. */
  applyEnvelopeConfig(config: NoteStart['envelope']): void {
    for (const voice of this.pool) {
      voice.applyEnvelope(config);
    }
  }

  /** Push filter cutoff/resonance panel values to every created voice. */
  applyFilterConfig(config: NoteStart['filter']): void {
    for (const voice of this.pool) {
      voice.applyFilterParams(config);
    }
  }

  /** Stop all voices and release their audio nodes. */
  dispose(): void {
    for (const note of [...this.order]) {
      const voice = this.active.get(note);
      if (voice) {
        voice.silence();
      }
    }
    this.active.clear();
    this.order.length = 0;
    for (const voice of this.pool) {
      voice.dispose();
    }
    this.pool.length = 0;
  }

  // -----------------------------------------------------------------------
  // Internal allocation
  // -----------------------------------------------------------------------

  private buildRequest(note: number, start: NoteStart): VoiceNoteRequest {
    return {
      ...start,
      note,
      ampPatch: this.ampPatch,
      // The manager's current global filter mode is authoritative for every
      // newly triggered (or retriggered) voice.
      filter: { ...start.filter, patch: this.filterPatch }
    };
  }

  /**
   * Obtain a voice for a brand-new note: prefer an idle pooled unit, then
   * create one up to maxVoices, otherwise evict the oldest held voice FIFO
   * after silencing it.
   */
  private acquireVoice(newNote: number): Voice {
    const idle = this.pool.find(voice => !this.isAssigned(voice));
    if (idle) {
      return idle;
    }

    if (this.pool.length < this.maxVoices) {
      const voice = new Voice(this.context, {
        output: this.output,
        lfoOutput: this.lfoOutput
      });
      this.pool.push(voice);
      return voice;
    }

    // Pool full and every unit active: recycle the oldest held voice.
    const oldestNote = this.order[0];
    const oldestVoice = this.active.get(oldestNote);
    if (!oldestVoice) {
      // Defensive: state inconsistency should never happen, but never block
      // a note on it. Create an extra voice rather than throwing.
      const voice = new Voice(this.context, {
        output: this.output,
        lfoOutput: this.lfoOutput
      });
      this.pool.push(voice);
      return voice;
    }

    // Make the evicted voice quiet BEFORE it is reused for the new note.
    oldestVoice.silence();
    this.active.delete(oldestNote);
    this.order.shift();
    this.evictionLog.push(oldestNote);
    if (this.onEvict) {
      this.onEvict(oldestNote, oldestVoice);
    }
    // The evicted unit is now idle and is reused for the incoming note.
    return oldestVoice;
  }

  private isAssigned(voice: Voice): boolean {
    let assigned = false;
    this.active.forEach(activeVoice => {
      if (activeVoice === voice) {
        assigned = true;
      }
    });
    return assigned;
  }

  /**
   * Resume the AudioContext when it is suspended. A suspended context must
   * be resumed from the first key press so the note actually sounds.
   * resume() is asynchronous but we do not need to await it; the scheduled
   * nodes start once the context resumes.
   */
  resume(): void {
    if (this.context.state === 'suspended') {
      try {
        const result = this.context.resume();
        if (result && typeof (result as Promise<void>).catch === 'function') {
          (result as Promise<void>).catch(() => {
            /* resume may be rejected by the browser; ignore */
          });
        }
      } catch {
        // Some stub/unsupported contexts may throw; note scheduling still
        // works for tests and real browsers resume on user gesture.
      }
    }
  }
}
