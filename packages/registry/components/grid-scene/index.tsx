"use client";

import { useEffect, useRef } from "react";

export interface GridSceneProps {
  /** Horizon line as a fraction of container height (0–1). */
  horizon?: number;
  /** Gap between the floor and ceiling as a fraction of container height (0–1). */
  gap?: number;
  /** Number of vertical perspective lines. */
  columns?: number;
  /** Number of horizontal grid rows receding into the distance (per plane). */
  rows?: number;
  /** Color of the grid lines (hex/rgb/hsl). */
  lineColor?: string;
  /** Glow color applied as a drop-shadow to the lines. */
  glowColor?: string;
  /** Background fill color. */
  bgColor?: string;
  /** Speed of the forward scrolling animation. 0 disables motion. */
  speed?: number;
  /** Maximum opacity of the grid lines (0–1). */
  opacity?: number;
  /** Line width in pixels. */
  lineWidth?: number;
  /** Whether to show the ceiling grid (mirrored above horizon). */
  showCeiling?: boolean;
  /** Whether to show the floor grid (below horizon). */
  showFloor?: boolean;
  className?: string;
}

/**
 * Every parameter the render loop needs. The component keeps the latest
 * snapshot in {@link GridScene.paramsRef} and the loop reads it on each frame,
 * so slider drags and preset switches are hot-updates: the canvas, the
 * ResizeObserver and the requestAnimationFrame loop are created exactly once
 * per mount and never rebuilt because a prop changed.
 */
interface GridSceneParams {
  horizon: number;
  gap: number;
  columns: number;
  rows: number;
  lineColor: string;
  glowColor: string;
  bgColor: string;
  speed: number;
  opacity: number;
  lineWidth: number;
  showCeiling: boolean;
  showFloor: boolean;
}

const DEFAULT_PARAMS: GridSceneParams = {
  horizon: 0.5,
  gap: 0.08,
  columns: 24,
  rows: 18,
  lineColor: "#00f3ff",
  glowColor: "#00f3ff",
  bgColor: "#050505",
  speed: 0.6,
  opacity: 0.85,
  lineWidth: 1,
  showCeiling: true,
  showFloor: true,
};

export function GridScene({
  horizon = DEFAULT_PARAMS.horizon,
  gap = DEFAULT_PARAMS.gap,
  columns = DEFAULT_PARAMS.columns,
  rows = DEFAULT_PARAMS.rows,
  lineColor = DEFAULT_PARAMS.lineColor,
  glowColor = DEFAULT_PARAMS.glowColor,
  bgColor = DEFAULT_PARAMS.bgColor,
  speed = DEFAULT_PARAMS.speed,
  opacity = DEFAULT_PARAMS.opacity,
  lineWidth = DEFAULT_PARAMS.lineWidth,
  showCeiling = DEFAULT_PARAMS.showCeiling,
  showFloor = DEFAULT_PARAMS.showFloor,
  className,
}: GridSceneProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /**
   * Scroll phase, owned by the single long-lived loop. It is only ever
   * advanced (`offsetRef.current += ...`) and is never reset when props change,
   * so dragging a slider or applying a preset keeps the animation continuous
   * instead of jumping back to the start.
   */
  const offsetRef = useRef(0);
  const rafRef = useRef<number>(0);

  // Latest props for the loop. Synced after every commit via an effect with
  // no dependency array, so the single mount-once loop reads fresh values on
  // its next frame while the loop effect itself never re-runs. Writing the ref
  // inside an effect (rather than during render) keeps render pure and complies
  // with the react-hooks/refs rule.
  const paramsRef = useRef<GridSceneParams>(DEFAULT_PARAMS);
  useEffect(() => {
    paramsRef.current = {
      horizon,
      gap,
      columns,
      rows,
      lineColor,
      glowColor,
      bgColor,
      speed,
      opacity,
      lineWidth,
      showCeiling,
      showFloor,
    };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    /**
     * Size reconfiguration only: updates the backing store and the DPR
     * transform. It never cancels/restarts the animation loop.
     */
    const resizeCanvas = (w: number, h: number) => {
      width = Math.max(0, w);
      height = Math.max(0, h);
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    // Synchronous first size; the ResizeObserver below delivers the real one
    // (and every later change) once layout is available.
    resizeCanvas(canvas.clientWidth, canvas.clientHeight);

    const resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) resizeCanvas(rect.width, rect.height);
    });
    resizeObserver.observe(canvas);

    // Window-level fallback for viewport/orientation changes that do not alter
    // the observed content box. Removed on cleanup together with the observer.
    const handleWindowResize = () => {
      resizeCanvas(canvas.clientWidth, canvas.clientHeight);
    };
    window.addEventListener("resize", handleWindowResize);

    /**
     * Draw a single perspective plane.
     * @param p         - Live parameters read from the ref for this frame
     * @param edgeY     - Pixel Y where the plane's near edge starts (gap boundary)
     * @param vanishY   - Pixel Y where perspective lines converge (horizon centre)
     * @param isFloor   - true = lines fan downward; false = fan upward
     */
    const drawPlane = (
      p: GridSceneParams,
      edgeY: number,
      vanishY: number,
      isFloor: boolean,
    ) => {
      const { columns: colCount, rows: rowCount, lineColor: color, glowColor: glow, opacity: alpha, lineWidth: lw } =
        p;

      const centerX = width / 2;
      const spread = width * 2;
      const bottomStep = spread / colCount;
      const topSpread = width;
      const topStep = topSpread / colCount;
      const yFar = isFloor ? height : 0;
      const planeHeight = isFloor ? height - edgeY : edgeY;

      // ── Vertical lines ────────────────────────────────────────────────────
      // Each line gets a gradient stroke: transparent at edgeY (near gap),
      // opaque at the far screen edge.
      for (let i = -colCount / 2; i <= colCount / 2; i++) {
        const xVanish = centerX + i * topStep;
        const xEdge = centerX + i * bottomStep;

        // Clip the line to start at edgeY (not vanishY)
        const tClip = Math.abs((edgeY - vanishY) / (yFar - vanishY || 1));
        const xStart = xVanish + tClip * (xEdge - xVanish);

        // Gradient: transparent at edgeY → opaque at yFar
        const grad = ctx.createLinearGradient(0, edgeY, 0, yFar);
        grad.addColorStop(0, color + "00"); // transparent at horizon edge
        grad.addColorStop(0.35, color); // fully opaque after ~35% depth
        grad.addColorStop(1, color);

        ctx.lineWidth = lw;
        ctx.strokeStyle = grad;
        ctx.globalAlpha = alpha;
        ctx.shadowBlur = 0;

        ctx.beginPath();
        ctx.moveTo(xStart, edgeY);
        ctx.lineTo(xEdge, yFar);
        ctx.stroke();
      }

      // ── Horizontal lines ──────────────────────────────────────────────────
      // Lines close to edgeY (horizon side) fade out; lines near the far edge
      // are fully opaque.
      const maxDepth = rowCount * 2;
      const progress = offsetRef.current % 1;

      for (let i = 0; i < maxDepth + 1; i++) {
        const rawT = i / rowCount + progress / rowCount;
        if (rawT <= 0) continue;

        const t = rawT;
        const depth = 1 - t * t; // quadratic: 1 near edgeY, 0 far away

        const y = isFloor
          ? edgeY + planeHeight * (1 - depth)
          : edgeY - planeHeight * (1 - depth);

        if (isFloor && y > height) continue;
        if (!isFloor && y < 0) continue;

        // normalised 0 = at edgeY (near gap), 1 = at far screen edge
        const distFromEdge = isFloor ? y - edgeY : edgeY - y;
        const normalised = Math.min(distFromEdge / planeHeight, 1);

        // Fade IN from horizon: transparent near gap edge → opaque further away
        const fadeIn = Math.min(normalised / 0.35, 1); // fully opaque after 35% depth
        ctx.globalAlpha = alpha * fadeIn;
        ctx.shadowColor = glow;
        ctx.shadowBlur = lw * 3;
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;

        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    };

    const draw = (p: GridSceneParams) => {
      const horizonY = height * p.horizon;
      const halfGap = (height * p.gap) / 2;

      // Floor starts below the gap; ceiling starts above the gap
      const floorEdgeY = horizonY + halfGap;
      const ceilEdgeY = horizonY - halfGap;

      ctx.fillStyle = p.bgColor;
      ctx.fillRect(0, 0, width, height);

      if (p.showFloor) drawPlane(p, floorEdgeY, horizonY, true);
      if (p.showCeiling) drawPlane(p, ceilEdgeY, horizonY, false);

      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    };

    let disposed = false;
    let last = performance.now();

    const tick = (now: number) => {
      // Safety guard: if a frame is queued after teardown for any reason,
      // never touch the released canvas/context and never reschedule.
      if (disposed) return;

      const dt = (now - last) / 1000;
      last = now;

      const p = paramsRef.current;
      if (p.speed !== 0) {
        offsetRef.current += p.speed * dt * 1.5;
      }

      draw(p);

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);

    // ── Teardown: release every resource this effect owns, in order ───────
    // Cancel the pending frame first so no tick can run (and reschedule) after
    // the observers/listener are gone.
    return () => {
      disposed = true;
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      resizeObserver.disconnect();
      window.removeEventListener("resize", handleWindowResize);
    };
    // Intentionally empty: all tunables are read from paramsRef inside the
    // loop. Only mount/unmount (and React StrictMode's simulated remount) run
    // this setup/cleanup pair.
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className={`absolute inset-0 w-full h-full${className ? ` ${className}` : ""}`}
      style={{ background: bgColor }}
    />
  );
}
