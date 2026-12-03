/**
 * Keeps a quality/source switch seamless.
 *
 * Before a new source is loaded we remember where the user was and whether the
 * video was playing. Once the browser can play the new source we put that time
 * back and, only if the video was playing before, continue playback.
 *
 * Every switch gets a new generation. Any `canplay`/`error` listener belongs to
 * the generation it was created for, so a listener left over from a previous
 * switch can never write an outdated time into a newer source.
 */

export interface SourceSwitchCallbacks {
  /**
   * Called once when the pending switch is finished, either because playback
   * was restored or because the switch failed / was cancelled. Useful for
   * clearing a `seeking` flag so a failed switch can't leave the UI stuck.
   */
  onSettled?: () => void;
}

interface PendingRestore {
  generation: number;
  time: number;
  shouldPlay: boolean;
}

export class SourceSwitchController {
  private generation = 0;
  private pending: PendingRestore | null = null;
  private video: HTMLVideoElement | null = null;
  private canPlayHandler: (() => void) | null = null;
  private errorHandler: (() => void) | null = null;
  private callbacks: SourceSwitchCallbacks;

  constructor(callbacks: SourceSwitchCallbacks = {}) {
    this.callbacks = callbacks;
  }

  isPending() {
    return this.pending !== null;
  }

  /**
   * Call right before the new source starts loading. Records the current
   * playback position/paused state and arms one-shot listeners for the new
   * source.
   */
  begin(video: HTMLVideoElement) {
    this.detach();

    const previous = this.pending;

    // If another switch is still waiting, keep the snapshot taken before the
    // first switch. The intermediate source may already have reset
    // `currentTime` to 0, and that value must not become the restore target.
    const time = previous ? previous.time : video.currentTime;
    const shouldPlay = previous ? previous.shouldPlay : !video.paused;

    const generation = ++this.generation;

    this.pending = { generation, time, shouldPlay };
    this.video = video;

    const canPlayHandler = () => {
      // Stale listener from an earlier switch: ignore it.
      if (this.pending?.generation !== generation) return;

      const completed = this.pending;

      this.pending = null;
      this.detach();
      this.restore(video, completed);
      this.callbacks.onSettled?.();
    };

    const errorHandler = () => {
      if (this.pending?.generation !== generation) return;

      this.cancel();
    };

    this.canPlayHandler = canPlayHandler;
    this.errorHandler = errorHandler;

    video.addEventListener('canplay', canPlayHandler);
    video.addEventListener('error', errorHandler);
  }

  /**
   * Drop a pending switch. Its listeners are removed (and any listener that
   * somehow survived is ignored because the generation has moved on).
   *
   * `onSettled` only runs if a switch was actually pending, so being called on
   * the initial mount (when there is nothing to cancel) is a no-op. Pass
   * `settle: false` when settling would update already-unmounted components.
   */
  cancel(options: { settle?: boolean } = {}) {
    const { settle = true } = options;
    const hadPending = this.pending !== null;

    this.pending = null;
    // Moving the generation on invalidates listeners we could not remove.
    this.generation++;
    this.detach();

    if (settle && hadPending) {
      this.callbacks.onSettled?.();
    }
  }

  private detach() {
    const video = this.video;

    if (video) {
      if (this.canPlayHandler) {
        video.removeEventListener('canplay', this.canPlayHandler);
      }

      if (this.errorHandler) {
        video.removeEventListener('error', this.errorHandler);
      }
    }

    this.canPlayHandler = null;
    this.errorHandler = null;
    this.video = null;
  }

  private restore(video: HTMLVideoElement, pending: PendingRestore) {
    const duration = video.duration;

    const target =
      Number.isFinite(duration) && duration > 0
        ? Math.min(pending.time, duration)
        : pending.time;

    try {
      video.currentTime = target;
    } catch (_error) {
      // Some browsers throw while the element is still loading a new source.
      // Never leave the player stuck in a seeking state because of it.
    }

    if (!pending.shouldPlay) return;

    try {
      const playResult = video.play();

      if (playResult && typeof playResult.catch === 'function') {
        playResult.catch(() => {
          // Autoplay may be blocked; the restore itself already succeeded.
        });
      }
    } catch (_error) {
      // Ignore: playback can be resumed by the user.
    }
  }
}
