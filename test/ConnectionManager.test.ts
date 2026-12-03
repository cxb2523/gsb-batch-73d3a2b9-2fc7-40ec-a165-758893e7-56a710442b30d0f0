/**
 * ConnectionManager tests: output target switching must remove all old
 * connections before creating the new one, identical targets must be a no-op,
 * and deleting a chain must tear down its nodes and connections.
 */
import { installMockAudio, isConnected, outgoingEdges } from "./mockAudioContext";
import { EffectsChain } from "../src/Model/Nodes/EffectsChain";
import { ConnectionManager } from "../src/Model/SongManagement/ConnectionManager";
import { test, assertEqual, assertDeepEqual, assertTrue, assertFalse, assertThrows } from "./harness";
import { assertChainInvariants } from "./chainAssertions";

const context = installMockAudio() as unknown as AudioContext;

function newManager(): ConnectionManager {
    return new ConnectionManager(context);
}

test("Bus defaults to a single Context output connection", () => {
    const manager = newManager();
    assertDeepEqual(manager.getConnections(manager.bus), ["Context"]);
    // postGain of the bus feeds the manager's output gain.
    assertTrue(isConnected((manager.bus as any)._postGain, manager.outputGain));
});

test("new chains are created connected to the Context", () => {
    const manager = newManager();
    const chain = manager.addChain();
    assertDeepEqual(manager.getConnections(chain), ["Context"]);
    assertTrue(isConnected((chain as any)._postGain, manager.outputGain));
    assertEqual(manager.chains.length, 1);
});

test("switching output Context -> Bus removes the old edge and creates the new one", () => {
    const manager = newManager();
    const chain = manager.addChain();
    const postGain = (chain as any)._postGain;

    // Before: chain -> output gain (Context)
    assertTrue(isConnected(postGain, manager.outputGain), "chain should initially feed the Context output gain");
    assertFalse(isConnected(postGain, (manager.bus as any).input), "chain must not yet feed the Bus input");

    manager.removeAllConnections(chain);
    manager.addConnection(chain, "Bus");

    assertDeepEqual(manager.getConnections(chain), ["Bus"]);
    assertFalse(isConnected(postGain, manager.outputGain), "old Context edge must be gone after the switch");
    assertTrue(isConnected(postGain, (manager.bus as any).input), "new Bus edge must exist after the switch");
    assertEqual(outgoingEdges(postGain).length, 1, "exactly one output connection after switching");
});

test("switching output Bus -> Context works and leaves no stale Bus edge", () => {
    const manager = newManager();
    const chain = manager.addChain();
    const postGain = (chain as any)._postGain;

    manager.removeAllConnections(chain);
    manager.addConnection(chain, "Bus");
    assertTrue(isConnected(postGain, (manager.bus as any).input));

    manager.removeAllConnections(chain);
    manager.addConnection(chain, "Context");

    assertDeepEqual(manager.getConnections(chain), ["Context"]);
    assertFalse(isConnected(postGain, (manager.bus as any).input), "old Bus edge must be gone");
    assertTrue(isConnected(postGain, manager.outputGain), "Context edge must be restored");
});

test("full Context -> Bus -> Context round trip ends with only the Context edge", () => {
    const manager = newManager();
    const chain = manager.addChain();
    const postGain = (chain as any)._postGain;

    for (const target of ["Bus", "Context"]) {
        manager.removeAllConnections(chain);
        manager.addConnection(chain, target);
    }

    assertDeepEqual(manager.getConnections(chain), ["Context"]);
    assertEqual(outgoingEdges(postGain).length, 1);
    assertTrue(isConnected(postGain, manager.outputGain));
    assertFalse(isConnected(postGain, (manager.bus as any).input));
});

test("addConnection refuses to duplicate an existing connection", () => {
    const manager = newManager();
    const chain = manager.addChain();
    const postGain = (chain as any)._postGain;

    manager.addConnection(chain, "Context"); // already connected to Context
    assertDeepEqual(manager.getConnections(chain), ["Context"]);
    assertEqual(outgoingEdges(postGain).length, 1, "duplicate connect must not create a second edge");
});

test("removeChain destroys the chain nodes and drops all its connections", () => {
    const manager = newManager();
    const chain = manager.addChain();
    chain.addEffect(0, EffectsChain.Gain());
    chain.addEffect(1, EffectsChain.Delay());
    const name = chain.chainName;
    const postGain = (chain as any)._postGain;

    manager.removeChain(name);

    assertEqual(manager.chains.length, 0, "chain list must be empty after removal");
    assertFalse(name in (manager as any)._possibleConnections, "chain name must be removed from possible connections");
    assertThrows(() => manager.getConnections(chain), Error, "connection record must be deleted");
    assertEqual(outgoingEdges(postGain).length, 0, "chain postGain must be disconnected on deletion");
    // The chain's external wiring is fully gone: no effect output still feeds the
    // post gain or any node outside the (now orphaned) chain.
    chain.effectNodes.forEach((node: any) => {
        assertEqual(outgoingEdges(node.output).length, 0,
            `effect ${node.name} output must be disconnected when the chain is destroyed`);
    });
    assertEqual(outgoingEdges(chain.input as any).length, 0,
        "chain input gain must be disconnected when the chain is destroyed");
});

test("removing one chain does not affect the Bus or other chains", () => {
    const manager = newManager();
    const first = manager.addChain();
    const second = manager.addChain();
    const firstPost = (first as any)._postGain;
    const secondPost = (second as any)._postGain;

    manager.removeChain(first.chainName);

    assertEqual(manager.chains.length, 1);
    assertEqual(manager.chains[0], second);
    assertEqual(outgoingEdges(firstPost).length, 0, "deleted chain disconnected");
    assertTrue(isConnected(secondPost, manager.outputGain), "surviving chain keeps its connection");
    assertTrue(isConnected((manager.bus as any)._postGain, manager.outputGain), "Bus keeps its connection");
});

test("invalid connection names are rejected", () => {
    const manager = newManager();
    const chain = manager.addChain();
    assertThrows(() => manager.addConnection(chain, "Nonexistent"), Error);
});

test("serialise -> deserialise round trip preserves effect order and output target", () => {
    const manager = newManager();
    const chain = manager.addChain();
    chain.addEffect(0, EffectsChain.Gain());
    chain.addEffect(1, EffectsChain.Filter());
    chain.addEffect(2, EffectsChain.Delay());
    chain.moveEffect(0, 2); // reorder so a non-default order is persisted
    manager.removeAllConnections(chain);
    manager.addConnection(chain, "Bus");

    const saved = manager.serialiseChains();
    const chainSettings = saved.find(s => s.chainName === "Chain 0")!;
    assertDeepEqual(chainSettings.effects.map(e => e.effectType),
        ["Filter", "Delay", "Gain"], "reordered effects must be serialised in list order");
    assertDeepEqual(chainSettings.connections, ["Bus"]);

    // Load into a brand-new manager (fresh audio graph).
    const restored = newManager();
    restored.deserialiseChains(saved);

    assertEqual(restored.chains.length, 1);
    const reloaded = restored.getChain("Chain 0");
    assertDeepEqual(reloaded.effects.map(e => e.effectType), ["Filter", "Delay", "Gain"]);
    assertDeepEqual(reloaded.effectNodes.map((n: any) => n.name), ["Filter", "Delay", "Gain"]);
    assertDeepEqual(restored.getConnections(reloaded), ["Bus"]);
    assertChainInvariants(reloaded);
    assertTrue(isConnected((reloaded as any)._postGain, (restored.bus as any).input),
        "reloaded chain must physically connect to the Bus");
    assertFalse(isConnected((reloaded as any)._postGain, restored.outputGain),
        "reloaded chain must not keep a Context edge when it targets the Bus");
});
