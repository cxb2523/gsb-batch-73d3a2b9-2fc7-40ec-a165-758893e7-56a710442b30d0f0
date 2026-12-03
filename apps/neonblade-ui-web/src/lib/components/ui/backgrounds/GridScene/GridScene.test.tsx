import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { GridScene, type GridSceneProps } from "./index";

/*
 * Deterministic verification for the GridScene hot-update refactor.
 *
 * The real browser clock / rAF / ResizeObserver / canvas are replaced with
 * controllable fakes so the suite can assert, frame by frame:
 *   1. mount creates exactly ONE getContext, ONE ResizeObserver and ONE
 *      requestAnimationFrame chain;
 *   2. every prop update (colors, opacity, lineWidth, speed, rows, columns,
 *      horizon, gap, toggles, preset-sized full objects) is consumed by the
 *      live loop WITHOUT re-running the effect (no new context/observer/tick);
 *   3. the scroll phase derived from the drawn horizontal lines advances
 *      continuously across prop changes instead of resetting to zero;
 *   4. unmount cancels the pending frame, disconnects the observer and removes
 *      the window resize listener, and no further canvas draws happen;
 *   5. a React StrictMode mount→cleanup→mount leaves exactly one live loop.
 */

const W = 800;
const H = 600;
const FRAME_MS = 1000 / 60;

/* ── Canvas 2D context mock ─────────────────────────────────────────────── */

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface CtxHarness {
  ctx: Record<string, unknown> & {
    fillRect: ReturnType<typeof vi.fn>;
    moveTo: ReturnType<typeof vi.fn>;
    lineTo: ReturnType<typeof vi.fn>;
    createLinearGradient: ReturnType<typeof vi.fn>;
  };
  segments: Segment[];
  alphaValues: number[];
}

function createCtxHarness(): CtxHarness {
  const segments: Segment[] = [];
  const alphaValues: number[] = [];
  let lastMove: [number, number] | null = null;

  const ctx: CtxHarness["ctx"] = {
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
      if (lastMove) {
        segments.push({ x1: lastMove[0], y1: lastMove[1], x2: x, y2: y });
      }
      lastMove = null;
    }),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  };

  // Record every globalAlpha assignment so opacity hot-updates are observable.
  Object.defineProperty(ctx, "globalAlpha", {
    configurable: true,
    get: () => (alphaValues.length ? alphaValues[alphaValues.length - 1] : 1),
    set: (value: number) => {
      alphaValues.push(value);
    },
  });

  return { ctx, segments, alphaValues };
}

/* ── ResizeObserver mock ─────────────────────────────────────────────────── */

type ROEntry = { contentRect: { width: number; height: number } };

class ResizeObserverMock {
  static instances: ResizeObserverMock[] = [];

  readonly callback: (entries: ROEntry[]) => void;
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();

  constructor(callback: (entries: ROEntry[]) => void) {
    this.callback = callback;
    ResizeObserverMock.instances.push(this);
  }

  trigger(width: number, height: number) {
    this.callback([{ contentRect: { width, height } }]);
  }
}

/* ── Controllable requestAnimationFrame clock ────────────────────────────── */

type FrameCallback = (now: number) => void;

interface RafHarness {
  clock: { now: number };
  raf: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  frame: (stepMs?: number) => void;
  pendingCount: () => number;
}

function installRafHarness(): RafHarness {
  const pending = new Map<number, FrameCallback>();
  let nextId = 0;
  const clock = { now: 0 };

  const raf = vi.fn((cb: FrameCallback) => {
    const id = ++nextId;
    pending.set(id, cb);
    return id;
  });
  const cancel = vi.fn((id: number) => {
    pending.delete(id);
  });

  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  vi.spyOn(performance, "now").mockImplementation(() => clock.now);

  const frame = (stepMs: number = FRAME_MS) => {
    clock.now += stepMs;
    // Snapshot + clear so a tick's reschedule lands in the fresh queue and a
    // single frame pumps exactly the live chain(s).
    const callbacks = Array.from(pending.values());
    pending.clear();
    for (const cb of callbacks) cb(clock.now);
  };

  return { raf, cancel, clock, frame, pendingCount: () => pending.size };
}

/* ── Mount helper ───────────────────────────────────────────────────────── */

interface MountedGridScene {
  raf: RafHarness;
  ctxH: CtxHarness;
  getContextSpy: MockInstance;
  addWindowSpy: MockInstance;
  removeWindowSpy: MockInstance;
  canvas: HTMLCanvasElement;
  ros: ResizeObserverMock[];
  rerender: (element: React.ReactElement) => void;
  unmount: () => void;
}

function mountGridScene(
  props: Partial<GridSceneProps> = {},
  options: { strictMode?: boolean } = {},
): MountedGridScene {
  ResizeObserverMock.instances.length = 0;
  const raf = installRafHarness();
  const ctxH = createCtxHarness();

  const getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(ctxH.ctx as unknown as RenderingContext);
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);

  const addWindowSpy = vi.spyOn(window, "addEventListener");
  const removeWindowSpy = vi.spyOn(window, "removeEventListener");

  const element = <GridScene {...props} />;
  const ui = options.strictMode ? (
    <React.StrictMode>{element}</React.StrictMode>
  ) : (
    element
  );
  const utils = render(ui);

  const canvas = utils.container.querySelector("canvas") as HTMLCanvasElement;

  // Deliver the initial size that a real ResizeObserver would report.
  for (const ro of ResizeObserverMock.instances) ro.trigger(W, H);

  return {
    raf,
    ctxH,
    getContextSpy,
    addWindowSpy,
    removeWindowSpy,
    canvas,
    ros: ResizeObserverMock.instances,
    rerender: utils.rerender,
    unmount: utils.unmount,
  };
}

/**
 * Estimate the scroll phase p = offsetRef.current % 1 from the floor's
 * horizontal line Y coordinates. For fixed geometry, every horizontal segment
 * satisfies y = edgeY + planeH * ((i + p) / rows)^2, so
 * `rows * sqrt((y - edgeY) / planeH) = i + p`; the smallest value is p
 * (the i = 0 line), which is exactly the continuous animation phase.
 */
function floorPhase(
  segments: Segment[],
  geometry: { horizon: number; gap: number; rows: number },
): number {
  const horizonY = H * geometry.horizon;
  const edgeY = horizonY + (H * geometry.gap) / 2;
  const planeH = H - edgeY;
  const qValues: number[] = [];
  for (const seg of segments) {
    // Horizontal segments exist on BOTH planes; keep only floor-side ones
    // (their y is at/ below the floor's near edge; ceiling lines are above
    // the horizon and would produce negative depths).
    if (seg.x1 === 0 && seg.x2 === W && seg.y1 >= edgeY - 1e-6) {
      const t = Math.sqrt(Math.max(0, (seg.y1 - edgeY) / planeH));
      qValues.push(geometry.rows * t);
    }
  }
  expect(qValues.length).toBeGreaterThan(0);
  return Math.min(...qValues);
}

const FULL_PROPS: GridSceneProps = {
  lineColor: "#00f3ff",
  glowColor: "#00f3ff",
  bgColor: "#050505",
  horizon: 0.5,
  gap: 0.08,
  columns: 24,
  rows: 18,
  speed: 0.6,
  opacity: 0.85,
  lineWidth: 1,
  showFloor: true,
  showCeiling: true,
};

/* ── Tests ──────────────────────────────────────────────────────────────── */

describe("GridScene hot-update lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("creates context/observer/loop once and reuses them through every prop update", () => {
    const m = mountGridScene({ ...FULL_PROPS });
    const { raf, ctxH, getContextSpy, addWindowSpy, removeWindowSpy } = m;

    // Mount: exactly one context acquisition, one observer, one resize listener
    // and the first rAF scheduled.
    expect(getContextSpy).toHaveBeenCalledTimes(1);
    expect(m.ros).toHaveLength(1);
    expect(raf.raf).toHaveBeenCalledTimes(1);
    expect(raf.cancel).not.toHaveBeenCalled();
    expect(addWindowSpy).toHaveBeenCalledWith("resize", expect.any(Function));

    // First pumped frame draws exactly one background.
    raf.frame();
    expect(ctxH.ctx.fillRect).toHaveBeenCalledTimes(1);

    // Simulate an aggressive slider drag / rapid preset switching: a commit
    // for every changed parameter, 24 times in a row, one frame after each.
    for (let i = 0; i < 24; i++) {
      m.rerender(
        <GridScene
          lineColor={i % 2 ? "#ff00ff" : "#39ff14"}
          glowColor="#a855f7"
          bgColor={i % 2 ? "#0a020a" : "#000000"}
          horizon={0.35 + (i % 6) * 0.08}
          gap={0.02 + (i % 8) * 0.03}
          columns={8 + (i % 12) * 2}
          rows={6 + (i % 10)}
          speed={i % 4 === 0 ? 0 : 0.2 + i * 0.08}
          opacity={0.2 + (i % 8) * 0.1}
          lineWidth={0.5 + (i % 6) * 0.6}
          showFloor={i % 2 === 0}
          showCeiling={i % 3 !== 0}
        />,
      );
      raf.frame();
    }

    // The mount effect never re-ran: no second context/observer and the same
    // tick closure is the only rAF callback ever registered.
    expect(getContextSpy).toHaveBeenCalledTimes(1);
    expect(m.ros).toHaveLength(1);
    const firstCallback = raf.raf.mock.calls[0][0] as FrameCallback;
    expect(raf.raf.mock.calls.every(([cb]) => cb === firstCallback)).toBe(true);

    // No teardown happened while dragging (cleanup only runs on unmount /
    // StrictMode remount).
    expect(raf.cancel).not.toHaveBeenCalled();
    expect(m.ros[0].disconnect).not.toHaveBeenCalled();
    expect(removeWindowSpy).not.toHaveBeenCalledWith(
      "resize",
      expect.any(Function),
    );

    // One draw per pumped frame: 1 initial + 24 update frames = 25, i.e. no
    // stacked/duplicate loops drawing the same frame.
    expect(ctxH.ctx.fillRect).toHaveBeenCalledTimes(25);

    // Last commit's values reached the loop on the final frame.
    expect(ctxH.ctx.fillStyle).toBe("#0a020a"); // i = 23 is odd
    expect(ctxH.ctx.strokeStyle).toBe("#ff00ff"); // last horizontal line color
  });

  it("keeps the scroll phase continuous across parameter and preset changes", () => {
    const m = mountGridScene({
      ...FULL_PROPS,
      showCeiling: false, // floor-only keeps the phase math unambiguous
    });
    const { raf, ctxH, getContextSpy } = m;

    const FRAME = FRAME_MS / 1000; // seconds per fake frame
    let expectedOffset = 0;
    const advanceExpected = (speed: number, frames = 1) => {
      expectedOffset += speed * FRAME * 1.5 * frames;
    };

    const geometryA = { horizon: 0.5, gap: 0.08, rows: 18 };
    const measurePhase = () => {
      ctxH.segments.length = 0;
      raf.frame();
      return floorPhase(ctxH.segments, geometryA);
    };

    // 10 frames at speed 0.6 → +0.015 per frame → phase 0.15.
    for (let i = 0; i < 10; i++) {
      advanceExpected(0.6);
      expect(measurePhase()).toBeCloseTo(expectedOffset % 1, 5);
    }

    // Apply a full "preset-like" update: colors/opacity/width, speed doubles,
    // AND geometry changes (rows 18→30, horizon/gap move). The phase must
    // continue from ~0.15, not restart at 0.
    const geometryB = { horizon: 0.52, gap: 0.1, rows: 30 };
    m.rerender(
      <GridScene
        lineColor="#ff00ff"
        glowColor="#ff00ff"
        bgColor="#0a020a"
        horizon={geometryB.horizon}
        gap={geometryB.gap}
        columns={28}
        rows={geometryB.rows}
        speed={1.2}
        opacity={0.4}
        lineWidth={2.5}
        showFloor
        showCeiling={false}
      />,
    );
    advanceExpected(1.2);
    ctxH.segments.length = 0;
    raf.frame();
    const phaseAfterUpdate = floorPhase(ctxH.segments, geometryB);
    expect(phaseAfterUpdate).toBeCloseTo(expectedOffset % 1, 5); // ≈ 0.18
    // A reset-to-zero implementation would yield ~0.03 here (one new-speed
    // frame from the origin); assert we are far from that.
    expect(phaseAfterUpdate).toBeGreaterThan(0.1);

    // Keep dragging with further geometry/toggle/color changes; phase keeps
    // tracking the uninterrupted offset. `currentGeo` tracks the geometry of
    // the props currently rendered (rerenders only happen on even iterations).
    const currentGeo = { ...geometryB };
    for (let i = 0; i < 6; i++) {
      if (i % 2 === 0) {
        currentGeo.horizon = geometryB.horizon + i * 0.005;
        m.rerender(
          <GridScene
            lineColor={i % 4 === 0 ? "#39ff14" : "#a855f7"}
            glowColor="#ffffff"
            bgColor="#000000"
            horizon={currentGeo.horizon}
            gap={geometryB.gap}
            columns={32}
            rows={geometryB.rows}
            speed={1.2}
            opacity={0.7}
            lineWidth={1.2}
            showFloor
            showCeiling
          />,
        );
      }
      advanceExpected(1.2);
      ctxH.segments.length = 0;
      raf.frame();
      expect(floorPhase(ctxH.segments, currentGeo)).toBeCloseTo(
        expectedOffset % 1,
        4,
      );
    }

    // Still a single mount/loop throughout.
    expect(getContextSpy).toHaveBeenCalledTimes(1);
    expect(m.ros).toHaveLength(1);
    const firstCallback = raf.raf.mock.calls[0][0] as FrameCallback;
    expect(raf.raf.mock.calls.every(([cb]) => cb === firstCallback)).toBe(true);
  });

  it("applies color/opacity/lineWidth/density/visibility on the next frame without remount", () => {
    const m = mountGridScene({
      lineColor: "#00f3ff",
      glowColor: "#00f3ff",
      bgColor: "#050505",
      horizon: 0.5,
      gap: 0.08,
      columns: 24,
      rows: 18,
      speed: 0, // static phase: deterministic line set
      opacity: 0.85,
      lineWidth: 1,
      showFloor: true,
      showCeiling: false,
    });
    const { raf, ctxH } = m;

    raf.frame(); // baseline floor-only frame: 25 vertical gradients (24+1)
    expect(ctxH.ctx.createLinearGradient).toHaveBeenCalledTimes(25);

    // Hot update: denser grid, both planes, new palette/alpha/width.
    ctxH.ctx.createLinearGradient.mockClear();
    ctxH.alphaValues.length = 0;
    m.rerender(
      <GridScene
        lineColor="#ff00ff"
        glowColor="#ff00ff"
        bgColor="#0a020a"
        horizon={0.5}
        gap={0.08}
        columns={40}
        rows={30}
        speed={0}
        opacity={0.4}
        lineWidth={2.5}
        showFloor
        showCeiling
      />,
    );
    raf.frame();

    // (columns + 1) vertical lines per plane × 2 planes = 41 × 2 = 82.
    expect(ctxH.ctx.createLinearGradient).toHaveBeenCalledTimes(82);
    const lastGradient =
      ctxH.ctx.createLinearGradient.mock.results.at(-1)?.value as {
        addColorStop: ReturnType<typeof vi.fn>;
      };
    expect(lastGradient.addColorStop).toHaveBeenCalledWith(0.35, "#ff00ff");
    expect(ctxH.ctx.strokeStyle).toBe("#ff00ff");
    expect(ctxH.ctx.fillStyle).toBe("#0a020a");
    expect(ctxH.alphaValues).toContain(0.4);
    expect(ctxH.ctx.lineWidth).toBe(2.5);

    // And flipping both planes off stops drawing geometry entirely while the
    // loop keeps running (background fill still happens once per frame).
    ctxH.ctx.fillRect.mockClear();
    ctxH.ctx.createLinearGradient.mockClear();
    m.rerender(
      <GridScene
        {...FULL_PROPS}
        speed={0}
        showFloor={false}
        showCeiling={false}
      />,
    );
    raf.frame();
    expect(ctxH.ctx.fillRect).toHaveBeenCalledTimes(1);
    expect(ctxH.ctx.createLinearGradient).not.toHaveBeenCalled();

    // No rebuild anywhere.
    expect(m.getContextSpy).toHaveBeenCalledTimes(1);
    expect(m.ros).toHaveLength(1);
  });

  it("releases rAF, ResizeObserver and the window resize listener on unmount", () => {
    const m = mountGridScene({ ...FULL_PROPS });
    const { raf, ctxH } = m;

    raf.frame();
    raf.frame();
    const fillsBeforeUnmount = ctxH.ctx.fillRect.mock.calls.length;
    expect(fillsBeforeUnmount).toBe(2);

    const resizeHandler = m.addWindowSpy.mock.calls.find(
      ([type]) => type === "resize",
    )?.[1] as EventListener | undefined;
    expect(resizeHandler).toBeTypeOf("function");

    // Real DOM resize event would invoke the listener while mounted.
    window.dispatchEvent(new Event("resize"));

    m.unmount();

    // The pending frame is cancelled and the queue is empty.
    expect(raf.cancel).toHaveBeenCalled();
    expect(raf.pendingCount()).toBe(0);
    expect(m.ros[0].disconnect).toHaveBeenCalledTimes(1);
    expect(m.removeWindowSpy).toHaveBeenCalledWith("resize", resizeHandler);

    // A resize event after unmount must not reach the removed handler
    // (removeEventListener was called with the same function reference).
    window.dispatchEvent(new Event("resize"));

    // Pump the clock several times: no callback may draw on the released ctx.
    for (let i = 0; i < 5; i++) raf.frame();
    expect(ctxH.ctx.fillRect.mock.calls.length).toBe(fillsBeforeUnmount);
  });

  it("leaves exactly one live loop after StrictMode mount/cleanup/remount", () => {
    const m = mountGridScene({ ...FULL_PROPS }, { strictMode: true });
    const { raf, ctxH } = m;

    // StrictMode mounts, cleans up the first effect, then mounts again.
    expect(m.ros).toHaveLength(2);
    expect(m.ros[0].disconnect).toHaveBeenCalledTimes(1);
    expect(m.ros[1].disconnect).not.toHaveBeenCalled();
    expect(raf.cancel).toHaveBeenCalled();
    expect(raf.pendingCount()).toBe(1); // only the second chain's frame queued

    // The active observer reports the size.
    m.ros[1].trigger(W, H);

    ctxH.ctx.fillRect.mockClear();
    for (let i = 0; i < 5; i++) raf.frame();

    // One tick per frame → exactly one background fill per frame; two stacked
    // loops would produce two fills (and double phase advance).
    expect(ctxH.ctx.fillRect).toHaveBeenCalledTimes(5);
    expect(raf.pendingCount()).toBe(1);
  });
});
