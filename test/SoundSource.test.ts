import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { SoundSource } from "../src/SoundSource";
import {
    asAudioNode,
    connectionsOf,
    FakeAudioBufferSourceNode,
    FakeAudioContext,
    FakeGainNode,
    FakePannerNode,
    installAudioFakes,
} from "../test-helpers/audioFakes";

describe("SoundSource", () => {
    let restoreFakes: () => void;
    let context: FakeAudioContext;
    let buffer: AudioBuffer;

    beforeEach(() => {
        restoreFakes = installAudioFakes();
        context = new FakeAudioContext();
        buffer = {} as AudioBuffer;
    });

    afterEach(() => restoreFakes());

    it("connects the panner node directly to the destination when no gain is configured", () => {
        const source = new SoundSource(asAudioNode(context.destination));

        assert.ok(source.node instanceof FakePannerNode);
        assert.equal(source.gainNode, undefined);
        assert.deepEqual([...connectionsOf(source.node)], [context.destination]);
    });

    it("connects panner -> gain -> destination when gain is configured", () => {
        const source = new SoundSource(asAudioNode(context.destination), { gain: 0.5 });

        assert.ok(source.gainNode instanceof FakeGainNode);
        assert.equal(source.gainNode.gain.value, 0.5);
        assert.deepEqual([...connectionsOf(source.node)], [source.gainNode]);
        assert.deepEqual([...source.gainNode.connectedTo], [context.destination]);
    });

    it("applies panner options", () => {
        const source = new SoundSource(asAudioNode(context.destination), {
            coneInnerAngle: 30,
            coneOuterAngle: 90,
            coneOuterGain: 0.25,
            distanceModel: "exponential",
            maxDistance: 42,
            panningModel: "HRTF",
            refDistance: 7,
            rolloffFactor: 0.4,
        });

        assert.equal(source.node.coneInnerAngle, 30);
        assert.equal(source.node.coneOuterAngle, 90);
        assert.equal(source.node.coneOuterGain, 0.25);
        assert.equal(source.node.distanceModel, "exponential");
        assert.equal(source.node.maxDistance, 42);
        assert.equal(source.node.panningModel, "HRTF");
        assert.equal(source.node.refDistance, 7);
        assert.equal(source.node.rolloffFactor, 0.4);
    });

    it("returns the new node from play and connects it to the panner", () => {
        const source = new SoundSource(asAudioNode(context.destination));
        const node = source.play(buffer) as unknown as FakeAudioBufferSourceNode;

        assert.ok(node instanceof FakeAudioBufferSourceNode);
        assert.deepEqual([...node.connectedTo], [source.node]);
        assert.deepEqual([...connectionsOf(source.node)], [context.destination]);
    });

    it("returns the new node from playOnChannel and connects it to the panner", () => {
        const source = new SoundSource(asAudioNode(context.destination));
        const node = source.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

        assert.ok(node instanceof FakeAudioBufferSourceNode);
        assert.deepEqual([...node.connectedTo], [source.node]);
    });

    it("replacement disconnects the old source from the panner and keeps the chain intact", () => {
        const source = new SoundSource(asAudioNode(context.destination));
        const oldNode = source.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
        const newNode = source.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

        assert.equal(oldNode.stopCount, 1);
        assert.equal(oldNode.disconnectCount, 1);
        assert.deepEqual([...oldNode.connectedTo], [], "the replaced source must not stay connected to the panner");
        assert.deepEqual([...newNode.connectedTo], [source.node]);
        assert.deepEqual([...connectionsOf(source.node)], [context.destination], "the panner chain must remain wired");
    });

    it("stopChannel disconnects the source without leaving dangling panner/gain connections", () => {
        const source = new SoundSource(asAudioNode(context.destination), { gain: 0.5 });
        const node = source.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

        source.stopChannel("music");

        assert.equal(node.stopCount, 1);
        assert.equal(node.disconnectCount, 1);
        assert.deepEqual([...node.connectedTo], []);
        assert.deepEqual([...connectionsOf(source.node)], [source.gainNode]);
        assert.deepEqual([...connectionsOf(source.gainNode!)], [context.destination]);
    });

    it("stopChannel on a missing channel is a silent no-op", () => {
        const source = new SoundSource(asAudioNode(context.destination));
        assert.doesNotThrow(() => source.stopChannel("missing"));
        assert.deepEqual([...connectionsOf(source.node)], [context.destination]);
    });

    it("natural end disconnects only the ended source and keeps the chain intact", () => {
        const source = new SoundSource(asAudioNode(context.destination), { gain: 0.5 });
        const first = source.play(buffer) as unknown as FakeAudioBufferSourceNode;
        const second = source.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

        first.fireEnded();

        assert.equal(first.disconnectCount, 1);
        assert.deepEqual([...first.connectedTo], []);
        assert.equal(second.disconnectCount, 0);
        assert.deepEqual([...second.connectedTo], [source.node]);
        assert.deepEqual([...connectionsOf(source.node)], [source.gainNode]);
        assert.deepEqual([...connectionsOf(source.gainNode!)], [context.destination]);
    });

    it("a late ended event after channel replacement does not disconnect the new source", () => {
        const source = new SoundSource(asAudioNode(context.destination));
        const oldNode = source.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;
        const newNode = source.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

        oldNode.fireEnded();

        assert.equal(newNode.disconnectCount, 0);
        assert.deepEqual([...newNode.connectedTo], [source.node]);
        assert.deepEqual([...connectionsOf(source.node)], [context.destination]);
    });

    it("stopAll disconnects every source while the panner/gain chain stays wired", () => {
        const source = new SoundSource(asAudioNode(context.destination), { gain: 0.5 });
        const freeNode = source.play(buffer) as unknown as FakeAudioBufferSourceNode;
        const channelNode = source.playOnChannel("music", buffer) as unknown as FakeAudioBufferSourceNode;

        source.stopAll();

        for (const node of [freeNode, channelNode]) {
            assert.equal(node.stopCount, 1);
            assert.equal(node.disconnectCount, 1);
            assert.deepEqual([...node.connectedTo], []);
        }
        assert.deepEqual([...connectionsOf(source.node)], [source.gainNode]);
        assert.deepEqual([...connectionsOf(source.gainNode!)], [context.destination]);
    });

    it("setPosition and setOrientation write through to the panner params, and setGain to the gain node", () => {
        const source = new SoundSource(asAudioNode(context.destination), { gain: 1 });
        source.setPosition(1, 2, 3);
        source.setOrientation(4, 5, 6);
        source.setGain(0.25);

        assert.equal(source.node.positionX.value, 1);
        assert.equal(source.node.positionY.value, 2);
        assert.equal(source.node.positionZ.value, 3);
        assert.equal(source.node.orientationX.value, 4);
        assert.equal(source.node.orientationY.value, 5);
        assert.equal(source.node.orientationZ.value, 6);
        assert.equal(source.gainNode!.gain.value, 0.25);
    });
});
