import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { SoundPlayer } from "../src/SoundPlayer";
import {
    asAudioNode,
    FakeAudioBufferSourceNode,
    FakeAudioContext,
    installAudioFakes,
} from "../test-helpers/audioFakes";

type SoundLocation = { type: "free" } | { type: "channel"; channel: string };

/**
 * Read the private record of a player to verify where each node is registered.
 * @param player The player to inspect.
 * @returns The internal map of active sounds and their location.
 */
function activeSoundsOf(player: SoundPlayer): Map<FakeAudioBufferSourceNode, SoundLocation> {
    return (player as unknown as { activeSounds: Map<FakeAudioBufferSourceNode, SoundLocation> }).activeSounds;
}

describe("SoundPlayer", () => {
    let restoreFakes: () => void;
    let context: FakeAudioContext;
    let player: SoundPlayer;
    let buffer: AudioBuffer;

    beforeEach(() => {
        restoreFakes = installAudioFakes();
        context = new FakeAudioContext();
        player = new SoundPlayer(asAudioNode(context.destination));
        buffer = {} as AudioBuffer;
    });

    afterEach(() => restoreFakes());

    describe("play (free sounds)", () => {
        it("registers the returned node in exactly one (free) location and connects it", () => {
            const node = player.play(buffer) as unknown as FakeAudioBufferSourceNode;

            assert.ok(node instanceof FakeAudioBufferSourceNode);
            assert.equal(node.startCount, 1);
            assert.deepEqual([...node.connectedTo], [context.destination]);
            assert.deepEqual(activeSoundsOf(player), new Map([[node, { type: "free" }]]));
        });

        it("keeps multiple free sounds in separate entries of the single record", () => {
            const first = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            const second = player.play(buffer) as unknown as FakeAudioBufferSourceNode;

            const record = activeSoundsOf(player);
            assert.equal(record.size, 2);
            assert.equal(record.get(first)?.type, "free");
            assert.equal(record.get(second)?.type, "free");
        });

        it("removes and disconnects a node when it ends naturally", () => {
            const node = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            node.fireEnded();

            assert.equal(activeSoundsOf(player).has(node), false);
            assert.equal(activeSoundsOf(player).size, 0);
            assert.equal(node.disconnectCount, 1);
            assert.deepEqual([...node.connectedTo], []);
            assert.equal(node.stopCount, 0);
        });

        it("ignores a late ended event of a node that is no longer recorded", () => {
            const node = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            player.stopAll();
            node.fireEnded();

            assert.equal(activeSoundsOf(player).size, 0);
            assert.equal(node.disconnectCount, 1, "the late event must not disconnect a second time");
        });

        it("a late ended event of one free node does not affect another free node", () => {
            const first = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            const second = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            player.stopAll();
            first.fireEnded();

            assert.equal(activeSoundsOf(player).has(second), false);
            assert.equal(second.disconnectCount, 1);
        });
    });

    describe("playOnChannel", () => {
        it("registers the returned new node in exactly one (channel) location", () => {
            const node = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

            assert.ok(node instanceof FakeAudioBufferSourceNode);
            assert.deepEqual(activeSoundsOf(player), new Map([[node, { type: "channel", channel: "music" }]]));
            assert.deepEqual([...node.connectedTo], [context.destination]);
        });

        it("replacement: removes, stops and disconnects the old node before registering the new one", () => {
            const oldNode = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            const newNode = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

            const record = activeSoundsOf(player);
            assert.equal(record.has(oldNode), false, "the replaced node must be removed from the record");
            assert.deepEqual(record, new Map([[newNode, { type: "channel", channel: "music" }]]));
            assert.equal(oldNode.stopCount, 1, "the replaced node must be stopped");
            assert.equal(oldNode.disconnectCount, 1, "the replaced node must be disconnected");
            assert.deepEqual([...oldNode.connectedTo], []);
            assert.equal(newNode.stopCount, 0, "the new node must not be stopped");
            assert.deepEqual([...newNode.connectedTo], [context.destination]);
        });

        it("replacement: a late ended event of the old node does not remove the new node", () => {
            const oldNode = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            const newNode = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            oldNode.fireEnded();

            const record = activeSoundsOf(player);
            assert.equal(record.has(oldNode), false);
            assert.deepEqual(record.get(newNode), { type: "channel", channel: "music" });
            assert.equal(newNode.disconnectCount, 0, "the new node must stay connected");
            assert.deepEqual([...newNode.connectedTo], [context.destination]);
        });

        it("keeps different channels independent, each node owning a single record entry", () => {
            const music = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            const speech = player.playOnChannel("speech", buffer) as unknown as FakeAudioBufferSourceNode;

            const record = activeSoundsOf(player);
            assert.equal(record.size, 2);
            assert.deepEqual(record.get(music), { type: "channel", channel: "music" });
            assert.deepEqual(record.get(speech), { type: "channel", channel: "speech" });

            const replacement = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            assert.equal(activeSoundsOf(player).has(music), false);
            assert.deepEqual(activeSoundsOf(player).get(speech), { type: "channel", channel: "speech" });
            assert.deepEqual(activeSoundsOf(player).get(replacement), { type: "channel", channel: "music" });
        });

        it("removes and disconnects a channel node when it ends naturally", () => {
            const node = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            node.fireEnded();

            assert.equal(activeSoundsOf(player).size, 0);
            assert.equal(node.disconnectCount, 1);
            assert.equal(node.stopCount, 0);
        });
    });

    describe("free and channel sounds share one record", () => {
        it("never stores the same node in two locations", () => {
            const freeNode = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            const channelNode = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

            const record = activeSoundsOf(player);
            assert.equal(record.size, 2);
            assert.equal(record.get(freeNode)?.type, "free");
            assert.deepEqual(record.get(channelNode), { type: "channel", channel: "music" });
        });

        it("stopping a channel leaves free sounds untouched and vice versa", () => {
            const freeNode = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            const channelNode = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

            player.stopChannel("music");
            assert.equal(activeSoundsOf(player).has(channelNode), false);
            assert.equal(channelNode.stopCount, 1);
            assert.equal(channelNode.disconnectCount, 1);
            assert.equal(activeSoundsOf(player).has(freeNode), true);
            assert.equal(freeNode.stopCount, 0);

            freeNode.fireEnded();
            assert.equal(activeSoundsOf(player).size, 0);
            assert.equal(freeNode.disconnectCount, 1);
        });
    });

    describe("stopChannel", () => {
        it("stops, disconnects and removes the node of an existing channel", () => {
            const node = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            player.stopChannel("music");

            assert.equal(activeSoundsOf(player).has(node), false);
            assert.equal(node.stopCount, 1);
            assert.equal(node.disconnectCount, 1);
            assert.deepEqual([...node.connectedTo], []);
        });

        it("does nothing silently for a channel that does not exist", () => {
            assert.doesNotThrow(() => player.stopChannel("missing"));
            assert.equal(activeSoundsOf(player).size, 0);
        });

        it("does nothing silently after the channel node ended naturally", () => {
            const node = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            node.fireEnded();
            assert.doesNotThrow(() => player.stopChannel("music"));
            assert.equal(node.stopCount, 0);
        });

        it("a late ended event after stopChannel does not resurrect or modify anything", () => {
            const node = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            player.stopChannel("music");
            node.fireEnded();

            assert.equal(activeSoundsOf(player).size, 0);
            assert.equal(node.disconnectCount, 1);
        });
    });

    describe("stopAll", () => {
        it("stops, disconnects and clears all free and channel sounds", () => {
            const freeOne = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            const freeTwo = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            const channelOne = player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
            const channelTwo = player.playOnChannel("speech", buffer) as unknown as FakeAudioBufferSourceNode;

            player.stopAll();

            assert.equal(activeSoundsOf(player).size, 0);
            for (const node of [freeOne, freeTwo, channelOne, channelTwo]) {
                assert.equal(node.stopCount, 1);
                assert.equal(node.disconnectCount, 1);
                assert.deepEqual([...node.connectedTo], []);
            }
        });

        it("is safe to call when nothing is playing", () => {
            assert.doesNotThrow(() => player.stopAll());
        });

        it("late ended events after stopAll do not throw and the record stays empty", () => {
            const nodes = [
                player.play(buffer) as unknown as FakeAudioBufferSourceNode,
                player.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode,
            ];
            player.stopAll();

            assert.doesNotThrow(() => nodes.forEach((node) => node.fireEnded()));
            assert.equal(activeSoundsOf(player).size, 0);
            for (const node of nodes) assert.equal(node.disconnectCount, 1);
        });

        it("new sounds played after stopAll are tracked independently", () => {
            player.play(buffer);
            player.playOnChannel("music", buffer);
            player.stopAll();

            const next = player.play(buffer) as unknown as FakeAudioBufferSourceNode;
            assert.deepEqual(activeSoundsOf(player), new Map([[next, { type: "free" }]]));
            assert.equal(next.disconnectCount, 0);
        });
    });
});
