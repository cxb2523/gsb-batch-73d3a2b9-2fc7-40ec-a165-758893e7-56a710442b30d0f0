//
// Replaceable Web Audio node stubs for automated tests.
//
// The production audio classes (Vco / Lpf / Vca / Adsr / Gate / Lfo) only
// talk to the AudioContext factory methods and the AudioNode/AudioParam
// surface. These stubs implement that surface while recording connections
// and parameter automation, so voice allocation and modulation routing can
// be asserted deterministically without a real AudioContext or sound card.
//

import { NoteStart } from '../voice-manager';
import {
  DEFAULT_OSCILLATOR_CONFIG,
  DEFAULT_ENVELOPE_CONFIG,
  DEFAULT_FILTER_CONFIG
} from '../synth-config';

export interface AutomationCall {
  method: string;
  args: number[];
}

/** Stub AudioParam that records every automation call and keeps `value`. */
export class StubAudioParam {
  value: number;
  /** Source nodes currently connected to this parameter. */
  readonly inputs: StubAudioNode[] = [];
  readonly calls: AutomationCall[] = [];

  constructor(value: number = 0) {
    this.value = value;
  }

  private record(method: string, args: number[]): this {
    this.calls.push({ method, args });
    return this;
  }

  setValueAtTime(value: number, time: number): this {
    this.value = value;
    return this.record('setValueAtTime', [value, time]);
  }

  linearRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    return this.record('linearRampToValueAtTime', [value, time]);
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    return this.record('exponentialRampToValueAtTime', [value, time]);
  }

  setTargetAtTime(value: number, time: number, timeConstant: number): this {
    return this.record('setTargetAtTime', [value, time, timeConstant]);
  }

  cancelScheduledValues(time: number): this {
    return this.record('cancelScheduledValues', [time]);
  }

  cancelAndHoldAtTime(time: number): this {
    return this.record('cancelAndHoldAtTime', [time]);
  }
}

/** Base stub AudioNode tracking outgoing and incoming connections. */
export class StubAudioNode {
  /** Destinations this node is connected to (nodes and params). */
  readonly connections = new Set<unknown>();
  /** Source nodes connected to this node (node-to-node edges). */
  readonly inputNodes: StubAudioNode[] = [];

  connect(destination: unknown): unknown {
    this.connections.add(destination);
    if (destination instanceof StubAudioParam) {
      destination.inputs.push(this);
    } else if (destination instanceof StubAudioNode) {
      destination.inputNodes.push(this);
    }
    return destination;
  }

  disconnect(destination?: unknown): void {
    if (destination === undefined) {
      this.connections.forEach(dest => this.removeEdge(dest));
      this.connections.clear();
      return;
    }
    this.connections.delete(destination);
    this.removeEdge(destination);
  }

  private removeEdge(destination: unknown): void {
    if (destination instanceof StubAudioParam) {
      const index = destination.inputs.indexOf(this);
      if (index >= 0) {
        destination.inputs.splice(index, 1);
      }
    } else if (destination instanceof StubAudioNode) {
      const index = destination.inputNodes.indexOf(this);
      if (index >= 0) {
        destination.inputNodes.splice(index, 1);
      }
    }
  }
}

export class StubOscillatorNode extends StubAudioNode {
  type: OscillatorType = 'sine';
  readonly frequency = new StubAudioParam(440);
  readonly detune = new StubAudioParam(0);
  started = false;
  stopped = false;

  start(_when?: number): void {
    this.started = true;
  }

  stop(_when?: number): void {
    this.stopped = true;
  }
}

export class StubGainNode extends StubAudioNode {
  readonly gain = new StubAudioParam(0);
}

export class StubBiquadFilterNode extends StubAudioNode {
  type: BiquadFilterType = 'lowpass';
  readonly frequency = new StubAudioParam(0);
  readonly Q = new StubAudioParam(0);
}

export class StubConstantSourceNode extends StubAudioNode {
  readonly offset = new StubAudioParam(0);
  started = false;

  start(_when?: number): void {
    this.started = true;
  }
}

export class StubAudioDestinationNode extends StubAudioNode {}

/** Minimal AudioContext replacement backed by the stub node factory. */
export class StubAudioContext {
  currentTime = 0;
  state: AudioContextState = 'running';
  readonly destination = new StubAudioDestinationNode();

  /** Plain resume; tests may spyOn this to assert suspension handling. */
  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  createOscillator(): StubOscillatorNode {
    return new StubOscillatorNode();
  }

  createGain(): StubGainNode {
    return new StubGainNode();
  }

  createBiquadFilter(): StubBiquadFilterNode {
    return new StubBiquadFilterNode();
  }

  createConstantSource(): StubConstantSourceNode {
    return new StubConstantSourceNode();
  }
}

/** Cast a stub context to the type expected by production code. */
export function asAudioContext(context: StubAudioContext): AudioContext {
  return context as unknown as AudioContext;
}

/** Cast a production-typed AudioNode back to its stub for introspection. */
export function stubNode(node: AudioNode): StubAudioNode {
  return node as unknown as StubAudioNode;
}

/** Cast a production-typed AudioParam back to its stub for introspection. */
export function stubParam(param: AudioParam): StubAudioParam {
  return param as unknown as StubAudioParam;
}

/** Build a valid NoteStart with independent-looking frequencies. */
export function makeNoteStart(frequency: number = 440): NoteStart {
  return {
    frequencies: [frequency, frequency, frequency],
    oscillators: [
      { ...DEFAULT_OSCILLATOR_CONFIG },
      { ...DEFAULT_OSCILLATOR_CONFIG },
      { ...DEFAULT_OSCILLATOR_CONFIG }
    ],
    envelope: { ...DEFAULT_ENVELOPE_CONFIG },
    filter: { ...DEFAULT_FILTER_CONFIG }
  };
}

/**
 * Return the source nodes currently driving an AudioParam stub.
 * Helper for routing assertions.
 */
export function inputsOf(param: unknown): StubAudioNode[] {
  return (param as StubAudioParam).inputs;
}
