/**
 * Shared assertions that the EffectsChain audio graph always forms one single
 * chain: input gain -> effect nodes in list order -> output gain, with no extra,
 * missing or duplicated edges.
 */
import { EffectsChain } from "../src/Model/Nodes/EffectsChain";
import { MockAudioNode, isConnected, outgoingEdges } from "./mockAudioContext";
import { assertDeepEqual, assertTrue, assertFalse } from "./harness";

function effectName(node: any): string {
    // tuna wrappers carry a static-ish `name` via their prototype descriptors.
    return node.name;
}

/**
 * Verifies, for a chain:
 *  1. settings.effects order equals effectNodes order (by type and identity),
 *  2. preGain -> first effect input -> ... -> last effect output -> postGain,
 *  3. every node on the chain has exactly one outgoing internal edge,
 *  4. there are no extra edges between unrelated nodes.
 */
export function assertChainInvariants(chain: EffectsChain): void {
    const settingsTypes = chain.effects.map(e => e.effectType);
    const nodeTypes = chain.effectNodes.map(effectName);

    assertDeepEqual(nodeTypes, settingsTypes,
        "Audio node order must match settings.effects order");
    if (chain.effectCount !== chain.effects.length) {
        throw new Error(`effectCount (${chain.effectCount}) must equal settings length (${chain.effects.length})`);
    }

    const preGain = (chain as any).input as MockAudioNode;
    const postGain = (chain as any)._postGain as MockAudioNode;
    const nodes = chain.effectNodes as any[];

    if (nodes.length === 0) {
        // Empty chain: pre gain feeds post gain directly.
        assertTrue(isConnected(preGain, postGain), "empty chain must connect preGain straight to postGain");
        assertDeepEqual(outgoingEdges(preGain), [postGain], "empty preGain must have the single postGain edge");
        return;
    }

    assertTrue(isConnected(preGain, nodes[0].input), "preGain must connect to first effect input");
    assertDeepEqual(outgoingEdges(preGain), [nodes[0].input], "preGain must have exactly one outgoing edge");

    for (let i = 0; i < nodes.length - 1; i++) {
        assertTrue(isConnected(nodes[i].output, nodes[i + 1].input),
            `effect ${i} (${effectName(nodes[i])}) must connect to effect ${i + 1} (${effectName(nodes[i + 1])})`);
        assertDeepEqual(outgoingEdges(nodes[i].output), [nodes[i + 1].input],
            `effect ${i} output must have exactly one outgoing edge`);
    }

    const last = nodes[nodes.length - 1];
    assertTrue(isConnected(last.output, postGain), "last effect output must connect to postGain");
    assertDeepEqual(outgoingEdges(last.output), [postGain], "last effect output must have exactly one edge");

    // No internal node may still point at a node that is not its successor.
    nodes.forEach((node, i) => {
        const expectedTarget = i === nodes.length - 1 ? postGain : nodes[i + 1].input;
        outgoingEdges(node.output).forEach(edge => {
            assertTrue(edge === expectedTarget,
                `unexpected edge from effect ${i}: ${effectName(node)} -> ${edge.constructor.name || "node"}`);
        });
    });
}

/**
 * Asserts that no edge of any kind currently exists between two nodes
 * (tuna wrapper inputs/outputs included). Works for both raw mock AudioNodes
 * and tuna wrapper objects.
 */
export function assertNoEdge(from: any, to: any, message?: string): void {
    const fromCandidates = [from.output || from].filter(Boolean);
    const toCandidates = [to.input || to].filter(Boolean);
    for (const f of fromCandidates) {
        for (const t of toCandidates) {
            assertFalse(isConnected(f, t), message || `an edge ${f.name || "node"} -> ${t.name || "node"} still exists`);
        }
    }
}

export function assertEdge(from: any, to: any, message?: string): void {
    const source = from.output || from;
    const target = to.input || to;
    assertTrue(isConnected(source, target), message || "expected edge does not exist");
}

/**
 * Builds IEffect settings of distinct, lightweight effect types.
 */
export function sampleEffects(): { type: string; make: () => any }[] {
    return [
        { type: "Gain", make: () => EffectsChain.Gain() },
        { type: "Filter", make: () => EffectsChain.Filter() },
        { type: "Delay", make: () => EffectsChain.Delay() },
        { type: "Compressor", make: () => EffectsChain.Compressor() },
        { type: "Overdrive", make: () => EffectsChain.Overdrive() },
    ];
}
