/**
 * EffectsChainPanel tests rendered into jsdom: output target switching, chain
 * deletion returning to the Bus view, and the panel staying consistent with the
 * underlying model after drag/remove operations.
 */
import "./setupDom";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { act } from "react-dom/test-utils";
import { isConnected, outgoingEdges } from "./mockAudioContext";
import { mockAudioContext } from "./setupDom";
import { EffectsChain } from "../src/Model/Nodes/EffectsChain";
import { ConnectionManager } from "../src/Model/SongManagement/ConnectionManager";
import { EffectsChainPanel } from "../src/View/ReactUI/EffectsChainPanel";
import { test, assertEqual, assertDeepEqual, assertTrue, assertFalse } from "./harness";
import { assertChainInvariants } from "./chainAssertions";

function renderPanel(manager: ConnectionManager): { panel: EffectsChainPanel; container: HTMLDivElement } {
    const container = document.createElement("div");
    document.body.appendChild(container);
    let panel: EffectsChainPanel = null as unknown as EffectsChainPanel;
    act(() => {
        panel = ReactDOM.render(
            React.createElement(EffectsChainPanel, {
                connectionManager: manager,
                hideShowCallback: () => { /* no-op */ },
            }),
            container,
        ) as EffectsChainPanel;
    });
    return { panel, container };
}

function buttons(container: HTMLElement): HTMLButtonElement[] {
    return Array.from(container.querySelectorAll("button"));
}

function findButtonByTitle(container: HTMLElement, title: string): HTMLButtonElement {
    const match = buttons(container).find(b => b.getAttribute("title") === title);
    if (!match) {
        throw new Error(`button titled "${title}" not found`);
    }
    return match;
}

function outputButton(container: HTMLElement): HTMLButtonElement {
    const listSection = container.querySelector(".effectProperty.list") as HTMLElement;
    const button = listSection.querySelector("button") as HTMLButtonElement;
    if (!button) {
        throw new Error("output selector button not found");
    }
    return button;
}

function effectLabels(container: HTMLElement): string[] {
    const known = new Set(Array.from(EffectsChain.possibleEffects.values()).map(fn => fn().effectType));
    return Array.from(container.querySelectorAll(".effectTitleText"))
        .map(p => p.textContent || "")
        .filter(text => known.has(text));
}

function newManager(): ConnectionManager {
    return new ConnectionManager(mockAudioContext as unknown as AudioContext);
}

/**
 * The panel's event handlers are private by design; tests invoke them through
 * this loose structural view of the component instance (the intersection with
 * the class itself would collapse to `never` because of its private members).
 */
interface PanelHandle {
    _selectedChainChanged(index: number): void;
    _connectionChanged(index: number, value: string): void;
    _deleteCurrentChain(): void;
    _moveEffect(oldIndex: number, newIndex: number): void;
    setState(partial: { currentChainNumber?: number }): void;
    state: { currentChainNumber: number; hidden: boolean };
    currentChain: EffectsChain;
}

function asPanel(panel: EffectsChainPanel): PanelHandle {
    return panel as unknown as PanelHandle;
}

test("panel initially shows the Bus with a Context-only output", () => {
    const manager = newManager();
    const { panel, container } = renderPanel(manager);

    assertEqual(panel.currentChain, manager.bus);
    assertEqual(outputButton(container).textContent, "Context");
    // The Bus delete button must be disabled.
    assertTrue(findButtonByTitle(container, "Delete Chain").disabled, "Bus cannot be deleted");
});

test("output target Context -> Bus -> Context rewires audio and updates the panel", () => {
    const manager = newManager();
    const chain = manager.addChain();
    const postGain = (chain as any)._postGain;
    const { panel, container } = renderPanel(manager);

    // Select the newly created chain (option index 1: Bus, Chain 0, New Chain...).
    act(() => { asPanel(panel)._selectedChainChanged(1); });
    assertEqual(panel.currentChain, chain);
    assertEqual(outputButton(container).textContent, "Context");
    assertTrue(isConnected(postGain, manager.outputGain));

    // Switch output to Bus (option index 1 inside ["Context", "Bus"]).
    act(() => { asPanel(panel)._connectionChanged(1, "Bus"); });
    assertDeepEqual(manager.getConnections(chain), ["Bus"]);
    assertEqual(outputButton(container).textContent, "Bus", "panel must show the new output target");
    assertTrue(isConnected(postGain, (manager.bus as any).input), "chain must feed the Bus input");
    assertFalse(isConnected(postGain, manager.outputGain), "old Context edge must be removed");
    assertEqual(outgoingEdges(postGain).length, 1);

    // Switch back to Context (option index 0).
    act(() => { asPanel(panel)._connectionChanged(0, "Context"); });
    assertDeepEqual(manager.getConnections(chain), ["Context"]);
    assertEqual(outputButton(container).textContent, "Context");
    assertTrue(isConnected(postGain, manager.outputGain), "Context edge must be restored");
    assertFalse(isConnected(postGain, (manager.bus as any).input), "old Bus edge must be removed");
    assertEqual(outgoingEdges(postGain).length, 1);
});

test("selecting the current output target again changes nothing", () => {
    const manager = newManager();
    const chain = manager.addChain();
    const postGain = (chain as any)._postGain;
    const { panel } = renderPanel(manager);
    act(() => { asPanel(panel)._selectedChainChanged(1); });

    const edgesBefore = outgoingEdges(postGain).slice();
    act(() => { asPanel(panel)._connectionChanged(0, "Context"); }); // already Context
    const edgesAfter = outgoingEdges(postGain).slice();

    assertDeepEqual(edgesAfter, edgesBefore, "no graph change allowed when target is unchanged");
    assertDeepEqual(manager.getConnections(chain), ["Context"]);
});

test("deleting the current chain returns the panel to the Bus view", () => {
    const manager = newManager();
    const chain = manager.addChain();
    chain.addEffect(0, EffectsChain.Gain());
    const { panel, container } = renderPanel(manager);

    act(() => { asPanel(panel)._selectedChainChanged(1); });
    assertEqual(panel.currentChain, chain);
    assertEqual(manager.chains.length, 1);

    act(() => { asPanel(panel)._deleteCurrentChain(); });

    assertEqual(manager.chains.length, 0, "chain must be removed from the model");
    assertEqual(asPanel(panel).state.currentChainNumber, 0, "panel state must return to the Bus index");
    assertEqual(panel.currentChain, manager.bus, "currentChain must resolve to the Bus");
    assertEqual(findButtonByTitle(container, "Delete Chain").disabled, true, "Bus delete button disabled again");
    assertDeepEqual(effectLabels(container), [], "deleted chain's effects must no longer be displayed");
});

test("panel stays on a valid chain even if state briefly points past the list", () => {
    const manager = newManager();
    manager.addChain();
    const { panel } = renderPanel(manager);

    act(() => { asPanel(panel)._selectedChainChanged(1); });
    manager.removeChain("Chain 0"); // model shrinks underneath the panel
    assertEqual(panel.currentChain, manager.bus, "stale selection must fall back to the Bus");
});

test("moving an effect through the panel keeps rendered order and graph in sync", () => {
    const manager = newManager();
    const chain = manager.addChain();
    const { panel, container } = renderPanel(manager);
    act(() => { asPanel(panel)._selectedChainChanged(1); });

    act(() => { chain.addEffect(0, EffectsChain.Gain()); });
    act(() => { chain.addEffect(1, EffectsChain.Filter()); });
    act(() => { chain.addEffect(2, EffectsChain.Delay()); });
    act(() => { asPanel(panel).setState({ currentChainNumber: 1 }); });

    assertDeepEqual(effectLabels(container), ["Gain", "Filter", "Delay"]);

    // Move the same effect twice via the panel entry point.
    act(() => { asPanel(panel)._moveEffect(0, 2); });
    assertDeepEqual(effectLabels(container), ["Filter", "Delay", "Gain"], "panel must re-render the new order");
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Filter", "Delay", "Gain"]);
    assertChainInvariants(chain);

    act(() => { asPanel(panel)._moveEffect(2, 1); });
    assertDeepEqual(effectLabels(container), ["Filter", "Gain", "Delay"]);
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Filter", "Gain", "Delay"]);
    assertChainInvariants(chain);
});

test("deleting the middle effect through the panel leaves a correct single chain", () => {
    const manager = newManager();
    const chain = manager.addChain();
    const { panel, container } = renderPanel(manager);
    act(() => { asPanel(panel)._selectedChainChanged(1); });

    act(() => { chain.addEffect(0, EffectsChain.Gain()); });
    act(() => { chain.addEffect(1, EffectsChain.Filter()); });
    act(() => { chain.addEffect(2, EffectsChain.Delay()); });
    act(() => { asPanel(panel).setState({ currentChainNumber: 1 }); });

    // The middle ChainEffect's delete button is the second "Delete Effect" button.
    const deleteButtons = buttons(container).filter(b => b.getAttribute("title") === "Delete Effect");
    assertEqual(deleteButtons.length, 3);
    act(() => { deleteButtons[1].click(); });

    assertDeepEqual(effectLabels(container), ["Gain", "Delay"]);
    assertDeepEqual(chain.effects.map(e => e.effectType), ["Gain", "Delay"]);
    assertChainInvariants(chain);
});

test("panel cannot reroute the Bus away from the Context", () => {
    const manager = newManager();
    const busPost = (manager.bus as any)._postGain;
    const { panel } = renderPanel(manager);

    const edgesBefore = outgoingEdges(busPost).slice();
    act(() => { asPanel(panel)._connectionChanged(1, "Bus"); });
    const edgesAfter = outgoingEdges(busPost).slice();

    assertDeepEqual(edgesAfter, edgesBefore, "Bus output must remain untouched");
    assertDeepEqual(manager.getConnections(manager.bus), ["Context"]);
});
