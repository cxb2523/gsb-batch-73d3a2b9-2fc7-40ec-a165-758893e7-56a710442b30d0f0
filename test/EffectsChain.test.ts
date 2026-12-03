/**
 * EffectsChain rewiring tests: addEffect / removeEffect / moveEffect must keep
 * the audio graph as a single chain whose order matches settings.effects at every
 * legal index, and disconnects must only ever touch the edges of the node involved.
 */
import { installMockAudio, isConnected, outgoingEdges } from "./mockAudioContext";
import { EffectsChain } from "../src/Model/Nodes/EffectsChain";
import { test, assertEqual, assertDeepEqual, assertThrows, assertTrue, assertFalse } from "./harness";
import { assertChainInvariants, assertNoEdge, assertEdge, sampleEffects } from "./chainAssertions";

const context = installMockAudio() as unknown as AudioContext;
const samples = sampleEffects();

function makeChain(): EffectsChain {
    return new EffectsChain(context, EffectsChain.createDefaults());
}

function addFive(chain: EffectsChain): void {
    samples.forEach((sample, index) => chain.addEffect(index, sample.make()));
}

test("empty chain connects preGain directly to postGain", () => {
    const chain = makeChain();
    assertChainInvariants(chain);
    assertEqual(chain.effectCount, 0);
});

test("constructor rebuilds the chain from settings in the same order", () => {
    const settings = EffectsChain.createDefaults();
    settings.effects = [EffectsChain.Gain(), EffectsChain.Delay(), EffectsChain.Filter()];
    const chain = new EffectsChain(context, settings);

    assertDeepEqual(chain.effects.map(e => e.effectType), ["Gain", "Delay", "Filter"]);
    assertDeepEqual(chain.effectNodes.map((n: any) => n.name), ["Gain", "Delay", "Filter"]);
    assertChainInvariants(chain);
});

test("addEffect at every legal index keeps graph and settings in sync", () => {
    const chain = makeChain();

    // First effect into an empty chain.
    chain.addEffect(0, samples[0].make());
    assertChainInvariants(chain);
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Gain"]);

    // Prepend.
    chain.addEffect(0, samples[1].make());
    assertChainInvariants(chain);
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Filter", "Gain"]);

    // Insert in the middle.
    chain.addEffect(1, samples[2].make());
    assertChainInvariants(chain);
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Filter", "Delay", "Gain"]);

    // Append.
    chain.addEffect(chain.effectCount, samples[3].make());
    assertChainInvariants(chain);
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Filter", "Delay", "Gain", "Compressor"]);

    // Repeated appends never create duplicate edges.
    const preGainEdges = outgoingEdges(chain.input as any);
    assertEqual(preGainEdges.length, 1, "preGain must keep a single outgoing edge");
});

test("addEffect rejects out-of-range indices", () => {
    const chain = makeChain();
    assertThrows(() => chain.addEffect(-1, EffectsChain.Gain()), RangeError);
    assertThrows(() => chain.addEffect(1, EffectsChain.Gain()), RangeError);
});

test("removeEffect at every index rewires neighbours and leaves them otherwise connected", () => {
    const chain = makeChain();
    addFive(chain);
    assertChainInvariants(chain);

    // Remove from the middle: the two neighbours must be joined directly.
    const before = chain.effectNodes.slice();
    const left = before[1];
    const right = before[3];
    const removed = before[2];

    chain.removeEffect(2);

    assertDeepEqual(chain.effects.map(e => e.effectType),
        ["Gain", "Filter", "Compressor", "Overdrive"]);
    assertChainInvariants(chain);
    assertEdge(left, right, "neighbours of the removed effect must be joined");
    assertNoEdge(removed, right, "removed node must not retain its old downstream edge");
    assertNoEdge(left, removed, "upstream node must no longer feed the removed node");

    // The removed node's internal tuna wiring is untouched (only its two chain
    // edges were disconnected, not the whole node).
    assertTrue(outgoingEdges(removed.input).length >= 1,
        "disconnect must only remove the node's chain edges, not its internal tuna wiring");

    // Remove the first node.
    const first = chain.effectNodes[0];
    chain.removeEffect(0);
    assertChainInvariants(chain);
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Filter", "Compressor", "Overdrive"]);
    assertNoEdge(first, chain.effectNodes[0], "old first node must be fully detached");

    // Remove the last node.
    const last = chain.effectNodes[chain.effectCount - 1];
    chain.removeEffect(chain.effectCount - 1);
    assertChainInvariants(chain);
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Filter", "Compressor"]);
    assertNoEdge(last, (chain as any)._postGain);

    // Remove down to an empty chain.
    chain.removeEffect(0);
    chain.removeEffect(0);
    assertEqual(chain.effectCount, 0);
    assertChainInvariants(chain);
});

test("removing a middle effect then reordering stays a correct single chain", () => {
    const chain = makeChain();
    addFive(chain);

    chain.removeEffect(2);
    assertChainInvariants(chain);

    // Reorder the remaining four in several directions.
    chain.moveEffect(0, 3);
    assertChainInvariants(chain);
    chain.moveEffect(2, 0);
    assertChainInvariants(chain);
    chain.moveEffect(1, 2);
    assertChainInvariants(chain);

    assertDeepEqual(chain.effects.map(e => e.effectType), chain.effectNodes.map((n: any) => n.name),
        "settings order must still match node order after remove + moves");
});

test("moveEffect moves the same effect twice and preserves node identity", () => {
    const chain = makeChain();
    addFive(chain);
    const movingNode = chain.effectNodes[1];
    const movingSetting = chain.effects[1];

    // First move: 1 -> 4.
    chain.moveEffect(1, 4);
    assertChainInvariants(chain);
    assertDeepEqual(chain.effects.map(e => e.effectType),
        ["Gain", "Delay", "Compressor", "Overdrive", "Filter"]);
    assertEqual(chain.effectNodes[4], movingNode, "the same audio node instance must be moved, not recreated");
    assertEqual(chain.effects[4], movingSetting, "the same settings object must be moved");

    // Second move of the SAME effect: 4 -> 0.
    chain.moveEffect(4, 0);
    assertChainInvariants(chain);
    assertDeepEqual(chain.effects.map(e => e.effectType),
        ["Filter", "Gain", "Delay", "Compressor", "Overdrive"]);
    assertEqual(chain.effectNodes[0], movingNode, "node identity must survive a second move");
    assertEqual(chain.effects[0], movingSetting, "settings identity must survive a second move");

    // No stale edge from the old positions survives either move.
    assertFalse(isConnected(chain.effectNodes[0].output, chain.effectNodes[2].input),
        "old adjacency from before the move must be gone");
});

test("moveEffect covers every legal index pair with matching settings order", () => {
    const base = makeChain();
    addFive(base);
    const expectedNames = ["Gain", "Filter", "Delay", "Compressor", "Overdrive"];

    for (let from = 0; from < 5; from++) {
        for (let to = 0; to < 5; to++) {
            const chain = makeChain();
            addFive(chain);
            chain.moveEffect(from, to);

            const reordered = expectedNames.slice();
            const [item] = reordered.splice(from, 1);
            reordered.splice(to, 0, item);

            assertDeepEqual(chain.effects.map(e => e.effectType), reordered,
                `settings mismatch moving ${from} -> ${to}`);
            assertDeepEqual(chain.effectNodes.map((n: any) => n.name), reordered,
                `node order mismatch moving ${from} -> ${to}`);
            assertChainInvariants(chain);
        }
    }
});

test("moveEffect with equal indices is a no-op and invalid indices throw", () => {
    const chain = makeChain();
    addFive(chain);
    const snapshot = chain.effectNodes.slice();

    chain.moveEffect(2, 2);
    assertDeepEqual(chain.effectNodes, snapshot, "equal-index move must change nothing");
    assertChainInvariants(chain);

    assertThrows(() => chain.moveEffect(-1, 0), RangeError);
    assertThrows(() => chain.moveEffect(0, 5), RangeError);
    assertThrows(() => chain.moveEffect(5, 0), RangeError);
});

test("a long mixed sequence always remains one single chain with no duplicate edges", () => {
    const chain = makeChain();
    chain.addEffect(0, EffectsChain.Gain());
    chain.addEffect(1, EffectsChain.Filter());
    chain.moveEffect(0, 1);
    chain.addEffect(chain.effectCount, EffectsChain.Delay());
    chain.moveEffect(2, 0);
    chain.removeEffect(1);
    chain.addEffect(1, EffectsChain.Compressor());
    chain.moveEffect(0, chain.effectCount - 1);
    chain.removeEffect(0);

    assertChainInvariants(chain);

    // Every internal node has exactly one outgoing edge (no duplicated stacking).
    chain.effectNodes.forEach((node: any) => {
        assertEqual(outgoingEdges(node.output).length, 1, "duplicate edge detected on effect output");
    });
    assertEqual(outgoingEdges(chain.input as any).length, 1);
});

test("postGain setter changes the output gain rather than the input gain", () => {
    const chain = makeChain();
    chain.preGain = 0.3;
    chain.postGain = 0.7;
    assertEqual(chain.preGain, 0.3);
    assertEqual(chain.postGain, 0.7);
    assertEqual((chain as any)._preGain.gain.value, 0.3);
    assertEqual((chain as any)._postGain.gain.value, 0.7);
});
