import type { SoundSource } from "./SoundSource";

export type PlayOptions = Omit<AudioBufferSourceOptions, "buffer">;

type SoundLocation = { type: "free" } | { type: "channel"; channel: string };

/**
 * Use this to play sounds. If you want to position your sounds, use a {@link SoundSource} instead.
 */
export class SoundPlayer<T extends AudioNode = AudioNode> {
    /**
     * The destination node to connect {@link AudioBufferSourceNode AudioBufferSourceNodes} to.
     * In the case of a {@link SoundSource}, this will be the panner node.
     */
    public readonly node: T;

    /**
     * All currently active sounds, each mapped to the single location it belongs to.
     * A sound is either a free sound ({@link SoundPlayer.play}) or belongs to one channel
     * ({@link SoundPlayer.playOnChannel}), never both.
     */
    private readonly activeSounds = new Map<AudioBufferSourceNode, SoundLocation>();

    /**
     * @param node The destination node to connect {@link AudioBufferSourceNode AudioBufferSourceNodes} to.
     */
    public constructor(node: T) {
        this.node = node;
    }

    /**
     * Creates an {@link AudioBufferSourceNode} and adds an "ended" event listener to its node.
     * @param audioBuffer The buffer to play.
     * @param options The options to apply on playback.
     * @returns The new {@link AudioBufferSourceNode}.
     */
    protected createSourceNode(audioBuffer: AudioBuffer, options?: PlayOptions) {
        const sourceNode = new AudioBufferSourceNode(this.node.context, options);
        sourceNode.buffer = audioBuffer;
        sourceNode.connect(this.node);
        sourceNode.start();

        sourceNode.addEventListener("ended", () => this.onSoundEnded(sourceNode));
        return sourceNode;
    }

    /**
     * Play an audio buffer.
     * @param audioBuffer The buffer to play.
     * @param options The options to apply on playback.
     * @returns A new {@link AudioBufferSourceNode}.
     */
    public play(audioBuffer: AudioBuffer, options?: PlayOptions) {
        const sourceNode = this.createSourceNode(audioBuffer, options);
        this.activeSounds.set(sourceNode, { type: "free" });
        return sourceNode;
    }

    /**
     * Play an audio buffer on a channel.
     * If an {@link AudioBufferSourceNode} is already running on the specified channel, it will be stopped first.
     * @param channel The channel to play the buffer on.
     * @param audioBuffer The buffer to play.
     * @param options The options to apply on playback.
     * @returns A new {@link AudioBufferSourceNode}.
     */
    public playOnChannel(channel: string, audioBuffer: AudioBuffer, options?: PlayOptions) {
        const sourceNode = this.createSourceNode(audioBuffer, options);
        this.stopChannelNode(channel);
        this.activeSounds.set(sourceNode, { type: "channel", channel });
        return sourceNode;
    }

    /**
     * Stop the {@link AudioBufferSourceNode} on a channel if any is currently playing.
     * Does nothing if no sound is playing on the given channel.
     * @param channel The channel to stop.
     */
    public stopChannel(channel: string) {
        this.stopChannelNode(channel);
    }

    /**
     * Stop all sounds.
     */
    public stopAll() {
        for (const sourceNode of this.activeSounds.keys()) this.releaseSourceNode(sourceNode);
        this.activeSounds.clear();
    }

    /**
     * Stop and release the sound currently playing on a channel (if any).
     * @param channel The channel whose sound to stop.
     */
    private stopChannelNode(channel: string) {
        const current = this.findChannelNode(channel);
        if (current) this.releaseSourceNode(current);
    }

    /**
     * Find the sound currently registered for a channel.
     * @param channel The channel to look up.
     * @returns The {@link AudioBufferSourceNode} on that channel, or undefined.
     */
    private findChannelNode(channel: string) {
        for (const [sourceNode, location] of this.activeSounds) {
            if (location.type === "channel" && location.channel === channel) return sourceNode;
        }
        return undefined;
    }

    /**
     * Remove a sound from the record, stop it and disconnect it from the destination node.
     * Only sounds that are still recorded are released, so a late "ended" event can never
     * affect a replacement sound.
     * @param sourceNode The {@link AudioBufferSourceNode} to release.
     */
    private releaseSourceNode(sourceNode: AudioBufferSourceNode) {
        if (!this.activeSounds.delete(sourceNode)) return;
        sourceNode.disconnect();
        try {
            sourceNode.stop();
        } catch {
            // The node may already have ended naturally, in which case stop() throws.
        }
    }

    /**
     * Will be called when an {@link AudioBufferSourceNode} ended.
     * The record is only cleaned up if the node is still registered at its own location,
     * so a late "ended" event of a replaced or stopped node can never remove a replacement.
     * @param sourceNode The {@link AudioBufferSourceNode} node that ended.
     */
    protected onSoundEnded(sourceNode: AudioBufferSourceNode) {
        if (!this.activeSounds.has(sourceNode)) return;
        this.activeSounds.delete(sourceNode);
        sourceNode.disconnect();
    }
}
