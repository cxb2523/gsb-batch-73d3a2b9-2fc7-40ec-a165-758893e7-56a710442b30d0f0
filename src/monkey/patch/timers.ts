import ChaosEvent from '@dispatcher/enum/chaosEvent';

import Patch from './patch';

class Timers extends Patch {
  #hasOriginalSetTimeout: boolean = false;
  #originalSetTimeout: typeof setTimeout | null = null;

  #hasOriginalSetInterval: boolean = false;
  #originalSetInterval: typeof setInterval | null = null;

  #hasOriginalRequestAnimationFrame: boolean = false;
  #originalRequestAnimationFrame: typeof requestAnimationFrame | null = null;

  #originalRafAnchor: number | null = null;

  #patchSetTimeout(): void {
    if (!this.#hasOriginalSetTimeout) {
      this.#originalSetTimeout = window.setTimeout;
      this.#hasOriginalSetTimeout = true;
    }

    if (typeof this.#originalSetTimeout !== 'function') return;

    const original: (handler: TimerHandler, timeout?: number, ...args: Array<unknown>) => number =
      this.#originalSetTimeout;

    const patched: typeof setTimeout = ((
      handler: TimerHandler,
      timeout?: number,
      ...args: Array<unknown>
    ): number => {
      const t: number = this.opt.timer.throttle;
      const requested: number = typeof timeout === 'number' && isFinite(timeout) ? timeout : 0;
      const scaled: number = Math.round(requested / t);

      if (typeof handler === 'function') {
        return original.call(
          window,
          () => {
            this.dispatcher.emit(ChaosEvent.timerChaos, {
              kind: 'setTimeout',
              type: 'throttle',
              scaled,
              requested
            });

            (handler as (...a: unknown[]) => void).apply(window, args);
          },
          scaled
        );
      }

      return original.call(window, handler, scaled);
    }) as typeof setTimeout;

    window.setTimeout = patched;
  }

  #patchSetInterval(): void {
    if (!this.#hasOriginalSetInterval) {
      this.#originalSetInterval = window.setInterval;
      this.#hasOriginalSetInterval = true;
    }

    if (typeof this.#originalSetInterval !== 'function') return;

    const original: (handler: TimerHandler, timeout?: number, ...args: Array<unknown>) => number =
      this.#originalSetInterval;

    const patched: typeof setInterval = ((
      handler: TimerHandler,
      timeout?: number,
      ...args: Array<unknown>
    ): number => {
      const t: number = this.opt.timer.throttle;
      const requested: number = typeof timeout === 'number' && isFinite(timeout) ? timeout : 0;
      const scaled: number = Math.round(requested / t);

      if (typeof handler === 'function') {
        return original.call(
          window,
          () => {
            this.dispatcher.emit(ChaosEvent.timerChaos, {
              kind: 'setInterval',
              type: 'throttle',
              scaled,
              requested
            });

            (handler as (...a: unknown[]) => void).apply(window, args);
          },
          scaled
        );
      }

      return original.call(window, handler, scaled);
    }) as typeof setInterval;

    window.setInterval = patched;
  }

  #patchRequestAnimationFrame(): void {
    if (!this.#hasOriginalRequestAnimationFrame) {
      this.#originalRequestAnimationFrame = window.requestAnimationFrame;
      this.#hasOriginalRequestAnimationFrame = true;
    }

    if (typeof this.#originalRequestAnimationFrame !== 'function') return;

    const original: typeof requestAnimationFrame = this.#originalRequestAnimationFrame;

    this.#originalRafAnchor = null;

    const patched: typeof requestAnimationFrame = ((callback: FrameRequestCallback): number => {
      const t: number = this.opt.timer.throttle;

      return original.call(window, (realTs: DOMHighResTimeStamp) => {
        if (this.#originalRafAnchor === null) {
          this.#originalRafAnchor = realTs;
        }

        const virtualTs: number = this.#originalRafAnchor + (realTs - this.#originalRafAnchor) * t;

        this.dispatcher.emit(ChaosEvent.timerChaos, {
          kind: 'requestAnimationFrame',
          type: 'throttle',
          scaled: virtualTs,
          requested: realTs
        });

        callback(virtualTs);
      });
    }) as typeof requestAnimationFrame;

    window.requestAnimationFrame = patched;
  }

  #restoreSetTimeout(): void {
    if (this.#hasOriginalSetTimeout) {
      window.setTimeout = this.#originalSetTimeout as typeof setTimeout;
    }

    this.#hasOriginalSetTimeout = false;
    this.#originalSetTimeout = null;
  }

  #restoreSetInterval(): void {
    if (this.#hasOriginalSetInterval) {
      window.setInterval = this.#originalSetInterval as typeof setInterval;
    }

    this.#hasOriginalSetInterval = false;
    this.#originalSetInterval = null;
  }

  #restoreRequestAnimationFrame(): void {
    if (this.#hasOriginalRequestAnimationFrame) {
      window.requestAnimationFrame = this.#originalRequestAnimationFrame as typeof requestAnimationFrame;
    }

    this.#hasOriginalRequestAnimationFrame = false;
    this.#originalRequestAnimationFrame = null;
    this.#originalRafAnchor = null;
  }

  protected apply(): void {
    if (this.opt.timer.throttle === 1.0) return;

    this.console.info('Patching timers');

    this.#patchSetTimeout();
    this.#patchSetInterval();
    this.#patchRequestAnimationFrame();
  }

  protected revert(): void {
    this.console.info('Restoring timers');

    this.#restoreSetTimeout();
    this.#restoreSetInterval();
    this.#restoreRequestAnimationFrame();
  }
}

export default Timers;
