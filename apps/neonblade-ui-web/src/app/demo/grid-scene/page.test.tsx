import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import GridSceneDemoPage from "./page";

/*
 * Integration test for the real /demo/grid-scene page: drives the actual
 * SliderRow / ColorRow / preset buttons and verifies that the page's existing
 * props-passing wiring reaches the single GridScene loop — slider and preset
 * changes hot-update colors/density and keep the scroll phase continuous,
 * without ever mounting a second loop.
 *
 * Canvas / rAF / ResizeObserver are faked exactly like in the component test.
 */

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href?: string;
    children?: ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// The page's chrome components (back button + copy-props button) pull in
// CSS / lucide / the `@` alias; they are irrelevant to the GridScene wiring
// under test, so replace them with trivial elements.
vi.mock(
  "../../../lib/components/ui/buttons/CornerCutButton",
  () => ({
    CornerCutButton: (props: { children?: ReactNode; [key: string]: unknown }) => {
      const { children, ...domProps } = props;
      // Strip component-specific props so they do not reach the DOM <button>.
      for (const key of [
        "size",
        "variant",
        "color",
        "corner",
        "cornerSize",
        "hoverEffect",
        "glowIntensity",
      ] as const) {
        delete domProps[key];
      }
      return (
        <button type="button" {...domProps}>
          {children}
        </button>
      );
    },
  }),
);

vi.mock("../../../components/CopyPropsButton", () => ({
  CopyPropsButton: () => <button type="button" aria-label="copy props" />,
}));

const W = 800;
const H = 600;
const FRAME_MS = 1000 / 60;

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

class ResizeObserverMock {
  static instances: ResizeObserverMock[] = [];
  readonly callback: (entries: Array<{ contentRect: { width: number; height: number } }>) => void;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(callback: ResizeObserverMock["callback"]) {
    this.callback = callback;
    ResizeObserverMock.instances.push(this);
  }
  trigger(width: number, height: number) {
    this.callback([{ contentRect: { width, height } }]);
  }
}

function floorPhase(
  segments: Segment[],
  geometry: { horizon: number; gap: number; rows: number },
): number {
  const horizonY = H * geometry.horizon;
  const edgeY = horizonY + (H * geometry.gap) / 2;
  const planeH = H - edgeY;
  const qValues: number[] = [];
  for (const seg of segments) {
    // Keep floor-side horizontal segments only (ceiling shares the same
    // moveTo(0,y)/lineTo(W,y) shape but lives above the horizon).
    if (seg.x1 === 0 && seg.x2 === W && seg.y1 >= edgeY - 1e-6) {
      qValues.push(
        geometry.rows * Math.sqrt(Math.max(0, (seg.y1 - edgeY) / planeH)),
      );
    }
  }
  expect(qValues.length).toBeGreaterThan(0);
  return Math.min(...qValues);
}

function installHarness() {
  ResizeObserverMock.instances.length = 0;

  const segments: Segment[] = [];
  let lastMove: [number, number] | null = null;
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    shadowColor: "",
    shadowBlur: 0,
    setTransform: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => {
      lastMove = [x, y];
    }),
    lineTo: vi.fn((x: number, y: number) => {
      if (lastMove) segments.push({ x1: lastMove[0], y1: lastMove[1], x2: x, y2: y });
      lastMove = null;
    }),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    globalAlpha: 1,
  };

  const pending = new Map<number, (now: number) => void>();
  let nextId = 0;
  const clock = { now: 0 };
  const raf = vi.fn((cb: (now: number) => void) => {
    const id = ++nextId;
    pending.set(id, cb);
    return id;
  });
  const cancel = vi.fn((id: number) => pending.delete(id));

  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  vi.spyOn(performance, "now").mockImplementation(() => clock.now);
  const getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(ctx as unknown as RenderingContext);
  const addWindowSpy = vi.spyOn(window, "addEventListener");
  const removeWindowSpy = vi.spyOn(window, "removeEventListener");

  const frame = (stepMs: number = FRAME_MS) => {
    clock.now += stepMs;
    const callbacks = Array.from(pending.values());
    pending.clear();
    for (const cb of callbacks) cb(clock.now);
  };

  return {
    ctx,
    segments,
    raf,
    cancel,
    frame,
    getContextSpy,
    addWindowSpy,
    removeWindowSpy,
    ros: ResizeObserverMock.instances,
  };
}

describe("/demo/grid-scene page controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("updates the live GridScene from sliders/colors/presets with continuous phase and one loop", () => {
    const h = installHarness();
    const utils = render(<GridSceneDemoPage />);
    for (const ro of h.ros) ro.trigger(W, H);

    const rangeInputs = utils.container.querySelectorAll('input[type="range"]');
    const colorInputs = utils.container.querySelectorAll('input[type="color"]');
    // Horizon, Gap, Columns, Rows, Speed, Opacity, Line Width
    expect(rangeInputs).toHaveLength(7);
    // Line Color, Glow Color, Bg Color
    expect(colorInputs).toHaveLength(3);

    const cyberGeometry = { horizon: 0.5, gap: 0.08, rows: 18 };
    const matrixGeometry = { horizon: 0.5, gap: 0.06, rows: 20 };
    const frameSeconds = FRAME_MS / 1000;
    let expectedOffset = 0;
    const runFrames = (n: number, speed: number) => {
      for (let i = 0; i < n; i++) {
        expectedOffset += speed * frameSeconds * 1.5;
        h.segments.length = 0;
        h.frame();
      }
    };

    // 8 frames on the initial CYBER preset (speed 0.6) → phase 0.12.
    runFrames(8, 0.6);
    expect(floorPhase(h.segments, cyberGeometry)).toBeCloseTo(0.12, 5);

    // Drag the Columns slider (3rd range input) to 48 → density hot-update.
    fireEvent.change(rangeInputs[2], { target: { value: "48" } });
    h.ctx.createLinearGradient.mockClear();
    runFrames(1, 0.6); // still CYBER speed
    expect(h.ctx.createLinearGradient).toHaveBeenCalledTimes((48 + 1) * 2);
    expect(floorPhase(h.segments, cyberGeometry)).toBeCloseTo(
      expectedOffset % 1,
      5,
    ); // ≈ 0.135

    // Change the Line Color picker → palette hot-update on the next frame.
    fireEvent.change(colorInputs[0], { target: { value: "#ff0000" } });
    h.ctx.createLinearGradient.mockClear();
    runFrames(1, 0.6);
    const lastGradient = h.ctx.createLinearGradient.mock.results.at(-1)?.value as {
      addColorStop: ReturnType<typeof vi.fn>;
    };
    expect(lastGradient.addColorStop).toHaveBeenCalledWith(0.35, "#ff0000");

    // Click the MATRIX preset → whole control state replaced; the canvas must
    // immediately show Matrix colors/density and the phase must not reset.
    fireEvent.click(screen.getByText("MATRIX"));
    h.ctx.createLinearGradient.mockClear();
    runFrames(1, 1.1); // MATRIX speed = 1.1
    expect(h.ctx.fillStyle).toBe("#000000");
    expect(h.ctx.createLinearGradient).toHaveBeenCalledTimes((32 + 1) * 2);
    const matrixGradient = h.ctx.createLinearGradient.mock.results.at(-1)?.value as {
      addColorStop: ReturnType<typeof vi.fn>;
    };
    expect(matrixGradient.addColorStop).toHaveBeenCalledWith(0.35, "#39ff14");
    expect(floorPhase(h.segments, matrixGeometry)).toBeCloseTo(
      expectedOffset % 1,
      5,
    ); // ≈ 0.1775, continuous from the CYBER run

    // The page interactions never rebuilt the GridScene resources.
    expect(h.getContextSpy).toHaveBeenCalledTimes(1);
    expect(h.ros).toHaveLength(1);
    const firstCallback = h.raf.mock.calls[0][0] as (now: number) => void;
    expect(h.raf.mock.calls.every(([cb]) => cb === firstCallback)).toBe(true);

    // Unmounting the page releases everything.
    const fillsBeforeUnmount = h.ctx.fillRect.mock.calls.length;
    utils.unmount();
    expect(h.cancel).toHaveBeenCalled();
    expect(h.ros[0].disconnect).toHaveBeenCalledTimes(1);
    expect(h.removeWindowSpy).toHaveBeenCalledWith("resize", expect.any(Function));
    for (let i = 0; i < 3; i++) h.frame();
    expect(h.ctx.fillRect.mock.calls.length).toBe(fillsBeforeUnmount);
  });
});
