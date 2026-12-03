import resolveConfig from 'tailwindcss/resolveConfig';
import twConfig from '@/../tailwind.config';

const tailwindConfig = resolveConfig(twConfig);

const lineColor = tailwindConfig.theme?.colors?.accent.toString() || '#FFFFFF';

/**
 * A normalized sample point.
 * `x` is the time progress in the `[0, 1]` range.
 * `y` is the value progress in the `[0, 1]` range.
 */
export type CanvasSample = {
  x: number;
  y: number;
};

/** Produces the next normalized sample for the current animation frame. */
export type CanvasFrameSampler = () => CanvasSample;

const maxPixelRatioLimit = 2;
const lineWidth = 5;

/**
 * Owns the canvas 2D surface and the single requestAnimationFrame loop that
 * paints the frequency curve segment by segment.
 *
 * The drawer is created once per mounted canvas and reused across playback
 * rounds. `start()` begins a fresh round (surface erased, curve state reset),
 * `stop()` cancels the frame loop while keeping the painted curve, and
 * `clear()` cancels the loop and wipes the canvas back to the idle state.
 */
export class CanvasDrawer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly resizeObserver: ResizeObserver | undefined;

  private frameId: number | undefined;
  private sampler: CanvasFrameSampler | undefined;

  private xPrev = 0;
  private yPrev = 0;
  private x = 0;
  private y = 0;

  constructor(canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('Could not get 2d context from canvas');
    }

    this.canvas = canvas;
    this.context = context;

    this.syncSize();

    if (typeof ResizeObserver === 'undefined') {
      this.resizeObserver = undefined;
    } else {
      this.resizeObserver = new ResizeObserver(() => {
        this.syncSize();
      });
      this.resizeObserver.observe(canvas);
    }
  }

  /**
   * Synchronizes the drawing buffer with the canvas's laid-out content box and
   * the device pixel ratio (capped at 2).
   *
   * The buffer is reassigned only when the target size actually changes, so
   * React strict-mode mount/cleanup/mount cycles (and constructing a drawer on
   * an existing canvas) can never multiply the backing size repeatedly.
   */
  public syncSize(): void {
    const pixelRatio = Math.min(
      window.devicePixelRatio || 1,
      maxPixelRatioLimit,
    );
    const rect = this.canvas.getBoundingClientRect();
    const computedStyle = window.getComputedStyle(this.canvas);

    // The bitmap is rendered inside the canvas content box, i.e. inside its
    // border and padding.
    const horizontalInset =
      Number.parseFloat(computedStyle.borderLeftWidth) +
      Number.parseFloat(computedStyle.borderRightWidth) +
      Number.parseFloat(computedStyle.paddingLeft) +
      Number.parseFloat(computedStyle.paddingRight);
    const verticalInset =
      Number.parseFloat(computedStyle.borderTopWidth) +
      Number.parseFloat(computedStyle.borderBottomWidth) +
      Number.parseFloat(computedStyle.paddingTop) +
      Number.parseFloat(computedStyle.paddingBottom);

    const contentWidth = Math.max(1, Math.round(rect.width - horizontalInset));
    const contentHeight = Math.max(1, Math.round(rect.height - verticalInset));

    const targetWidth = Math.round(contentWidth * pixelRatio);
    const targetHeight = Math.round(contentHeight * pixelRatio);

    if (this.canvas.width !== targetWidth) {
      this.canvas.width = targetWidth;
    }

    if (this.canvas.height !== targetHeight) {
      this.canvas.height = targetHeight;
    }
  }

  /** Whether the segment-drawing frame loop is currently scheduled. */
  public get isRunning(): boolean {
    return this.frameId !== undefined;
  }

  /**
   * Starts a new drawing round: cancels any previous loop, re-syncs the buffer
   * size, erases the surface, resets the curve state and schedules the first
   * frame.
   */
  public start(sampler: CanvasFrameSampler): void {
    this.stop();
    this.syncSize();

    this.sampler = sampler;
    this.resetCurveState();
    this.erase();

    this.frameId = requestAnimationFrame(this.drawFrame);
  }

  /** Cancels the animation frame loop without clearing the painted curve. */
  public stop(): void {
    if (this.frameId === undefined) {
      return;
    }

    cancelAnimationFrame(this.frameId);
    this.frameId = undefined;
  }

  /** Cancels the loop, erases the canvas and resets the curve to idle. */
  public clear(): void {
    this.stop();
    this.sampler = undefined;
    this.resetCurveState();
    this.erase();
  }

  /** Cancels the loop and disconnects resize observation (component unmount). */
  public dispose(): void {
    this.clear();
    this.resizeObserver?.disconnect();
  }

  private resetCurveState(): void {
    this.xPrev = 0;
    this.yPrev = 0;
    this.x = 0;
    this.y = 0;
  }

  private erase(): void {
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private readonly drawFrame = (): void => {
    // Paint the segment between the previous sample and the current one first,
    // then sample the next point — this preserves the original frame ordering
    // (the origin segment is a zero-length dot at the bottom-left corner).
    this.paintSegment();

    const sample = this.sampler?.();

    if (sample) {
      this.xPrev = this.x;
      this.yPrev = this.y;
      this.x = sample.x;
      this.y = sample.y;
    }

    this.frameId = requestAnimationFrame(this.drawFrame);
  };

  private paintSegment(): void {
    this.context.strokeStyle = lineColor;
    this.context.lineWidth = lineWidth;
    this.context.beginPath();

    const x1 = Math.round(this.xPrev * this.canvas.width);
    const x2 = Math.round(this.x * this.canvas.width);
    const y1 = Math.round((1 - this.yPrev) * this.canvas.height);
    const y2 = Math.round((1 - this.y) * this.canvas.height);

    this.context.moveTo(x1, y1);
    this.context.lineTo(x2, y2);
    this.context.stroke();
  }
}
