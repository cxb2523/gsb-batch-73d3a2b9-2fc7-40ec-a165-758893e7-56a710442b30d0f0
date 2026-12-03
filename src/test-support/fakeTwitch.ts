export interface RecordedCall {
  name: 'play' | 'pause' | 'seek';
  arg?: number;
}

export interface RemovedListener {
  event: string;
  callback: () => void;
}

type PlayerEvent = string;

/**
 * In-memory replacement for Twitch.Player, usable in jsdom tests.
 *
 * It records every call (play/pause/seek), keeps its own listener registry
 * (so add/removeEventListener can be asserted) and tracks destruction.
 */
export class FakeTwitchPlayer {
  static instances: FakeTwitchPlayer[] = [];

  static readonly READY: PlayerEvent = 'ready';
  static readonly PAUSE: PlayerEvent = 'pause';
  static readonly PLAYING: PlayerEvent = 'playing';
  static readonly ERROR: PlayerEvent = 'error';
  static readonly ENDED: PlayerEvent = 'ended';

  static reset(): void {
    FakeTwitchPlayer.instances = [];
  }

  readonly elementId: string;
  readonly options: {
    width: number | string;
    height: number | string;
    video: number;
    autoplay?: boolean;
  };
  readonly calls: RecordedCall[] = [];
  readonly removedListeners: RemovedListener[] = [];
  destroyed = false;
  private readonly listeners: {[event: string]: Array<() => void>} = {};

  constructor(
    elementId: string,
    options: {
      width: number | string;
      height: number | string;
      video: number;
      autoplay?: boolean;
    }
  ) {
    this.elementId = elementId;
    this.options = options;
    FakeTwitchPlayer.instances.push(this);
  }

  addEventListener(event: PlayerEvent, callback: () => void): void {
    if (!this.listeners[event]) {
      this.listeners[event] = [];
    }
    this.listeners[event].push(callback);
  }

  removeEventListener(event: PlayerEvent, callback: () => void): void {
    this.removedListeners.push({event, callback});
    const list = this.listeners[event];
    if (list) {
      this.listeners[event] = list.filter(cb => cb !== callback);
    }
  }

  emit(event: PlayerEvent): void {
    const list = this.listeners[event];
    if (list) {
      for (const callback of list.slice()) {
        callback();
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
  }

  getCurrentTime(): number {
    return 0;
  }

  isPaused(): boolean {
    return true;
  }

  pause(): void {
    this.calls.push({name: 'pause'});
  }

  play(): void {
    this.calls.push({name: 'play'});
  }

  seek(pos: number): void {
    this.calls.push({name: 'seek', arg: pos});
  }
}

/** Installs the fake Twitch global and returns a cleanup function. */
export function installFakeTwitch(): () => void {
  const fake = {Player: FakeTwitchPlayer};
  const globalWithTwitch = globalThis as unknown as {
    Twitch?: unknown;
  };
  const previous = globalWithTwitch.Twitch;
  globalWithTwitch.Twitch = fake;
  const windowWithTwitch = window as unknown as {Twitch?: unknown};
  windowWithTwitch.Twitch = fake;
  FakeTwitchPlayer.reset();
  return () => {
    globalWithTwitch.Twitch = previous;
    windowWithTwitch.Twitch = previous;
    FakeTwitchPlayer.reset();
  };
}
