/**
 * Sets up a jsdom DOM environment plus the mock Web Audio globals BEFORE any
 * React / EffectsChain module is imported. Import this module first in tests
 * that render React components.
 */
import { JSDOM } from "jsdom";
import { performance as nodePerformance } from "node:perf_hooks";
import { installMockAudio, MockAudioContext } from "./mockAudioContext";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
});

const g = globalThis as any;

g.window = dom.window;
g.document = dom.window.document;
g.navigator = dom.window.navigator;
g.HTMLElement = dom.window.HTMLElement;
g.Element = dom.window.Element;
g.Node = dom.window.Node;
g.Event = dom.window.Event;
g.CustomEvent = dom.window.CustomEvent;
g.DOMException = dom.window.DOMException;
g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
g.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(nodePerformance.now()), 0) as unknown as number;
g.cancelAnimationFrame = (id: number) => clearTimeout(id);
g.performance = nodePerformance;
g.pointerdown = "pointerdown";

export const mockAudioContext: MockAudioContext = installMockAudio();
