/**
 * Smoke check: the mock AudioContext must be able to drive the real tuna library
 * and EffectsChain, and edge tracking must reflect what they actually wire up.
 */
import { installMockAudio, MockAudioContext, outgoingEdges, isConnected } from "./mockAudioContext";
import { EffectsChain } from "../src/Model/Nodes/EffectsChain";

const mockContext = installMockAudio();

if (!(mockContext instanceof MockAudioContext)) {
    throw new Error("mock context not installed");
}
const context = mockContext as unknown as AudioContext;

const chain = new EffectsChain(context, EffectsChain.createDefaults());
chain.addEffect(0, EffectsChain.Gain());
chain.addEffect(1, EffectsChain.Delay());
chain.addEffect(0, EffectsChain.Filter());

const postGain = (chain as any)._postGain;

const names = chain.effects.map(e => e.effectType);
console.log("settings order:", names.join(" -> "));
console.log("node names:", chain.effectNodes.map(n => n.name).join(" -> "));

if (names.join(",") !== "Filter,Gain,Delay") {
    throw new Error("settings order wrong: " + names.join(","));
}
if (!isConnected(chain.input as any, chain.effectNodes[0].input)) {
    throw new Error("preGain not connected to first effect input");
}
for (let i = 0; i < chain.effectNodes.length - 1; i++) {
    if (!isConnected(chain.effectNodes[i].output, chain.effectNodes[i + 1].input)) {
        throw new Error(`edge ${i} -> ${i + 1} missing`);
    }
}
if (!isConnected(chain.effectNodes[2].output, postGain)) {
    throw new Error("last effect not connected to postGain");
}
// Every internal chain node should fan out to exactly one downstream node.
chain.effectNodes.forEach((node, i) => {
    if (outgoingEdges(node.output).length !== 1) {
        throw new Error(`effect ${i} output has ${outgoingEdges(node.output).length} edges`);
    }
});
if (outgoingEdges(chain.input as any).length !== 1) {
    throw new Error("preGain should have exactly one outgoing edge");
}
if (outgoingEdges(postGain).length !== 0) {
    throw new Error("postGain should not be connected yet");
}
console.log("SMOKE OK");
