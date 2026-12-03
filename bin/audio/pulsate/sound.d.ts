import { PulsateSolver } from "./math.js";
export declare class PulsateSound {
    private readonly context;
    private readonly solver;
    private readonly sequencer;
    private readonly meterWorklet;
    private readonly fragmentation;
    private readonly masterGain;
    private playing;
    private readonly voices;
    constructor(context: AudioContext, solver: PulsateSolver, buffer: AudioBuffer);
    private scheduleCollisionVoice;
    private disposeVoice;
    cancelPendingVoices(): void;
    get domElement(): HTMLElement;
    get isPlaying(): boolean;
    start(): void;
    pause(): void;
    resume(): void;
    togglePlayback(): void;
    clear(): void;
}
