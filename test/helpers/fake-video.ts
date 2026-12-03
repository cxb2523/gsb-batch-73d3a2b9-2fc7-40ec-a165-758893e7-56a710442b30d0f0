/**
 * Test helpers for the Player source-switch tests.
 *
 * `jsdom` does not implement media playback, so the video element is driven
 * manually: `src`, `currentTime`, `duration`, `paused` and `play()` are faked
 * while the real element still emits real DOM events (`canplay`, `error`).
 */

export class FakeVideo {
  element: HTMLVideoElement;
  /** Duration reported after the new source is loaded. */
  loadingDuration: number;

  private pausedState = true;
  private time = 0;
  private mediaDuration = NaN;
  private srcValue = '';

  constructor(element: HTMLVideoElement, options: { playing?: boolean } = {}) {
    this.element = element;
    this.loadingDuration = 120;
    this.pausedState = !options.playing;

    const define = (key: string, descriptor: PropertyDescriptor) =>
      Object.defineProperty(element, key, {
        configurable: true,
        ...descriptor,
      });

    define('paused', { get: () => this.pausedState });
    define('ended', { get: () => false });
    define('currentTime', {
      get: () => this.time,
      set: (value: number) => {
        this.time = value;
      },
    });
    define('duration', {
      get: () => this.mediaDuration,
      set: (value: number) => {
        this.mediaDuration = value;
      },
    });
    define('src', {
      get: () => this.srcValue,
      set: (value: string) => {
        this.srcValue = value;
        // A browser resets playback state when a new source is assigned.
        this.time = 0;
        this.pausedState = true;
        this.mediaDuration = NaN;
      },
    });

    element.load = jest.fn(() => {
      // The new source is loaded but not yet decoded.
      this.mediaDuration = this.loadingDuration;
    });

    element.play = jest.fn(() => {
      this.pausedState = false;

      return Promise.resolve();
    });

    element.pause = jest.fn(() => {
      this.pausedState = true;
    });
  }

  /** Simulates the new source becoming playable. */
  emitCanPlay() {
    this.element.dispatchEvent(new Event('canplay'));
  }

  /** Simulates the element failing to load / play the source. */
  emitError() {
    this.element.dispatchEvent(new Event('error'));
  }

  get currentTime() {
    return this.time;
  }

  get paused() {
    return this.pausedState;
  }
}
