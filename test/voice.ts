import {
  CustomOscillatorType,
  customOscillatorTypes,
  customOscillators,
} from '../lib';
import Reverb from 'soundbank-reverb';
import type { ReverbNode } from 'soundbank-reverb';

export type ReverbFactory = (context: BaseAudioContext) => ReverbNode;

/**
 * Everything that makes up a single sounding note. Keeping these references
 * lets the demo stop the note and tear down its audio graph when the key is
 * released, instead of leaving nodes connected forever.
 */
export type DemoVoice = {
  oscillator: OscillatorNode;
  gain: GainNode;
  reverb: ReverbNode;
};

/**
 * Owns the (deliberately monophonic) voice used by the demo page. The same
 * logic is used by the acceptance tests, so the page and the tests exercise
 * identical release behaviour.
 */
export class DemoVoiceController {
  private voice: DemoVoice | null = null;
  private selectedType: CustomOscillatorType;
  private readonly createReverb: ReverbFactory;

  constructor(
    private readonly context: BaseAudioContext,
    initialType: CustomOscillatorType = customOscillatorTypes[0],
    createReverb: ReverbFactory = Reverb,
  ) {
    this.selectedType = initialType;
    this.createReverb = createReverb;
  }

  get currentType(): CustomOscillatorType {
    return this.selectedType;
  }

  getCurrentVoice(): DemoVoice | null {
    return this.voice;
  }

  /**
   * Selects a timbre. If a note is currently sounding it is stopped first,
   * so a held key never keeps playing the previous timbre after the user
   * changes the dropdown.
   */
  setType(type: CustomOscillatorType): void {
    this.selectedType = type;
    this.release();
  }

  press(frequency: number): void {
    // The demo is monophonic: start the new note only after releasing the
    // previous one, which also stops it if a second key is held down.
    this.release();

    const oscillator = customOscillators[this.selectedType](this.context);
    oscillator.frequency.value = frequency;

    const gain = this.context.createGain();
    gain.gain.value = 0.2; // TODO: Control this with an input[type=range].

    const reverb = this.createReverb(this.context);
    reverb.time = 1;
    reverb.wet.value = 0.8;
    reverb.dry.value = 0.6;

    oscillator.connect(gain).connect(reverb).connect(this.context.destination);
    oscillator.start();

    this.voice = { oscillator, gain, reverb };
  }

  /**
   * Stops the sounding note and disconnects the oscillator from its gain and
   * reverb nodes. The references are cleared before any Web Audio call so a
   * second release (e.g. keyUp after a timbre change) is a harmless no-op.
   */
  release(): void {
    const voice = this.voice;

    if (!voice) {
      return;
    }

    this.voice = null;

    voice.oscillator.stop();
    voice.oscillator.disconnect(voice.gain);
    voice.gain.disconnect(voice.reverb);
    voice.reverb.disconnect(this.context.destination);
  }
}
