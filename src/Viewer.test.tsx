import React from 'react';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {Viewer} from './components/Viewer/Viewer';
import {PlayerState} from './types';
import {
  FakeTwitchPlayer,
  installFakeTwitch,
  RecordedCall,
} from './test-support/fakeTwitch';
import {
  FetchController,
  installDeferredFetch,
  twitchVideoResponse,
} from './test-support/fakeFetch';

const VIDEO_DATE = new Date('2026-01-01T10:00:00.000Z');

function makeProps() {
  return {
    id: 0,
    clientId: 'client',
    accessToken: 'token',
    setVideoInfo: jest.fn(),
    setPlayerReady: jest.fn(),
    onChange: jest.fn(),
    width: 320,
  };
}

function typeInto(input: HTMLInputElement, value: string) {
  // Read the value setter from the element's own prototype chain so it works
  // even if the input belongs to another realm/global. The native setter is
  // required for React's value tracker to observe the new value.
  let proto: object | null = Object.getPrototypeOf(input);
  let setter: ((v: string) => void) | undefined;
  while (proto && !setter) {
    setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set as
      | ((v: string) => void)
      | undefined;
    if (!setter) {
      proto = Object.getPrototypeOf(proto);
    }
  }
  setter?.call(input, value);
  fireEvent.change(input);
}

function pickVideo(video: number) {
  const input = screen.getByPlaceholderText(
    'Twitch video URL'
  ) as HTMLInputElement;
  typeInto(input, 'https://www.twitch.tv/videos/' + video);
  fireEvent.click(screen.getByDisplayValue('Watch'));
}

function setDelay(value: string) {
  const input = screen.getByDisplayValue('00:00') as HTMLInputElement;
  typeInto(input, value);
  fireEvent.click(screen.getByDisplayValue('Set'));
}

function calls(player: FakeTwitchPlayer): RecordedCall[] {
  return player.calls;
}

describe('Viewer player lifecycle', () => {
  let cleanupTwitch: () => void;
  let fetchController: FetchController;

  beforeEach(() => {
    cleanupTwitch = installFakeTwitch();
    fetchController = installDeferredFetch();
  });

  afterEach(() => {
    cleanupTwitch();
    jest.restoreAllMocks();
  });

  test('creates a player after the video information response arrives', async () => {
    const props = makeProps();
    render(<Viewer {...props} />);

    pickVideo(100);
    expect(fetchController.fetchMock).toHaveBeenCalledTimes(1);

    await fetchController.resolve(0, {
      status: 200,
      json: async () => twitchVideoResponse(100, VIDEO_DATE.toISOString()),
    });

    await waitFor(() =>
      expect(FakeTwitchPlayer.instances).toHaveLength(1)
    );
    const player = FakeTwitchPlayer.instances[0];
    expect(player.options.video).toBe(100);
    expect(player.destroyed).toBe(false);
    expect(props.setVideoInfo).toHaveBeenCalledWith(0, {
      startDate: VIDEO_DATE,
      duration: 3600,
    });
  });

  test('destroys the old player, its timer and listener when switching videos', async () => {
    const props = makeProps();
    render(<Viewer {...props} />);

    pickVideo(100);
    await fetchController.resolve(0, {
      status: 200,
      json: async () => twitchVideoResponse(100, VIDEO_DATE.toISOString()),
    });
    await waitFor(() =>
      expect(FakeTwitchPlayer.instances).toHaveLength(1)
    );
    const firstPlayer = FakeTwitchPlayer.instances[0];

    // The picker was replaced by the player view after the first pick;
    // reset to get it back, then pick the new video.
    fireEvent.click(screen.getByDisplayValue('Reset'));
    await screen.findByPlaceholderText('Twitch video URL');
    pickVideo(200);

    // Old player was torn down before the new request even resolves
    expect(firstPlayer.destroyed).toBe(true);
    expect(firstPlayer.removedListeners).toEqual([
      {event: FakeTwitchPlayer.PLAYING, callback: expect.any(Function)},
    ]);

    await fetchController.resolve(1, {
      status: 200,
      json: async () => twitchVideoResponse(200, VIDEO_DATE.toISOString()),
    });
    await waitFor(() =>
      expect(FakeTwitchPlayer.instances).toHaveLength(2)
    );
    expect(FakeTwitchPlayer.instances[1].options.video).toBe(200);
    expect(FakeTwitchPlayer.instances[1].destroyed).toBe(false);
  });

  test('discards a stale video information response after switching videos', async () => {
    const props = makeProps();
    render(<Viewer {...props} />);

    pickVideo(100);
    // Reset brings the picker back so a second video can be chosen
    fireEvent.click(screen.getByDisplayValue('Reset'));
    await screen.findByPlaceholderText('Twitch video URL');
    pickVideo(200);
    expect(fetchController.fetchMock).toHaveBeenCalledTimes(2);

    // The first (old) response arrives last and must be dropped entirely
    await fetchController.resolve(1, {
      status: 200,
      json: async () =>
        twitchVideoResponse(200, '2026-02-02T10:00:00.000Z'),
    });
    await fetchController.resolve(0, {
      status: 200,
      json: async () =>
        twitchVideoResponse(100, '2026-01-01T10:00:00.000Z'),
    });

    await waitFor(() =>
      expect(FakeTwitchPlayer.instances).toHaveLength(1)
    );
    const player = FakeTwitchPlayer.instances[0];
    expect(player.options.video).toBe(200);
    // The stale response never created video info for video 100 or a second
    // player; only the reset (undefined) and video 200's info were reported
    const infoCalls = props.setVideoInfo.mock.calls.filter(
      call => call[1] !== undefined
    );
    expect(infoCalls).toHaveLength(1);
    expect(infoCalls[0][0]).toBe(0);
    expect(infoCalls[0][1]).toEqual(
      expect.objectContaining({
        startDate: new Date('2026-02-02T10:00:00.000Z'),
      })
    );
  });

  test('reset destroys the player and ignores a response arriving afterwards', async () => {
    const props = makeProps();
    render(<Viewer {...props} />);

    pickVideo(100);
    await fetchController.resolve(0, {
      status: 200,
      json: async () => twitchVideoResponse(100, VIDEO_DATE.toISOString()),
    });
    await waitFor(() =>
      expect(FakeTwitchPlayer.instances).toHaveLength(1)
    );
    const player = FakeTwitchPlayer.instances[0];

    fireEvent.click(screen.getByDisplayValue('Reset'));
    expect(player.destroyed).toBe(true);
    expect(props.setVideoInfo).toHaveBeenLastCalledWith(0, undefined);
    // The picker is shown again
    expect(
      screen.getByPlaceholderText('Twitch video URL')
    ).toBeInTheDocument();

    // A second video picked right before resetting resolves late: no player
    pickVideo(200);
    // Reset again while the request is in flight
    fireEvent.click(screen.getByDisplayValue('Reset'));
    await fetchController.resolve(1, {
      status: 200,
      json: async () => twitchVideoResponse(200, VIDEO_DATE.toISOString()),
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(FakeTwitchPlayer.instances).toHaveLength(1);
    expect(FakeTwitchPlayer.instances[0].destroyed).toBe(true);
  });

  test('an in-flight response after unmount never writes back', async () => {
    const props = makeProps();
    const {unmount} = render(<Viewer {...props} />);

    pickVideo(100);
    unmount();

    await fetchController.resolve(0, {
      status: 200,
      json: async () => twitchVideoResponse(100, VIDEO_DATE.toISOString()),
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(FakeTwitchPlayer.instances).toHaveLength(0);
    expect(props.setVideoInfo).not.toHaveBeenCalled();
  });

  test('unmount clears the start timer and destroys the player', async () => {
    jest.useFakeTimers();
    const props = makeProps();
    const {rerender, unmount} = render(<Viewer {...props} />);

    pickVideo(100);
    await fetchController.resolve(0, {
      status: 200,
      json: async () => twitchVideoResponse(100, VIDEO_DATE.toISOString()),
    });
    await waitFor(() =>
      expect(FakeTwitchPlayer.instances).toHaveLength(1)
    );
    const player = FakeTwitchPlayer.instances[0];

    // Playing state asking for a position before the video start schedules
    // a delayed start timer
    const playingBeforeStart: PlayerState = {
      state: 'playing',
      offset: (VIDEO_DATE.getTime() - (Date.now() + 60000)) / 1000,
    };
    rerender(<Viewer {...props} state={playingBeforeStart} />);
    expect(player.calls.map(c => c.name)).toContain('pause');
    unmount();
    expect(player.destroyed).toBe(true);

    // Advancing the timers must not reach the destroyed player
    const callsBefore = calls(player).length;
    act(() => {
      jest.advanceTimersByTime(120000);
    });
    expect(calls(player)).toHaveLength(callsBefore);
    jest.useRealTimers();
  });
});

describe('Viewer synchronization', () => {
  let cleanupTwitch: () => void;

  beforeEach(() => {
    cleanupTwitch = installFakeTwitch();
  });

  afterEach(() => {
    cleanupTwitch();
    jest.restoreAllMocks();
  });

  async function renderReadyViewer(state?: PlayerState) {
    const globalWithFetch = globalThis as unknown as {
      fetch: (...args: unknown[]) => Promise<unknown>;
    };
    globalWithFetch.fetch = jest.fn(async () => ({
      status: 200,
      json: async () => twitchVideoResponse(100, VIDEO_DATE.toISOString()),
    }));
    const props = makeProps();
    const view = render(<Viewer {...props} state={state} />);
    pickVideo(100);
    await waitFor(() =>
      expect(FakeTwitchPlayer.instances).toHaveLength(1)
    );
    const player = FakeTwitchPlayer.instances[0];
    player.calls.length = 0;
    return {player, props, ...view};
  }

  test('buffering seeks then plays, and reports ready once playing fires', async () => {
    const seekPosition = new Date(VIDEO_DATE.getTime() + 30000);
    const buffering: PlayerState = {
      state: 'buffering',
      position: seekPosition,
      videosBuffering: new Set([0]),
    };
    const {player, props, rerender} = await renderReadyViewer();

    rerender(<Viewer {...props} state={buffering} />);
    expect(calls(player).map(c => c.name)).toEqual(['seek', 'play']);
    expect(player.calls[0].arg).toBeCloseTo(30);

    // Embed fires PLAYING: viewer pauses and tells the app it is ready
    act(() => {
      player.emit(FakeTwitchPlayer.PLAYING);
    });
    expect(calls(player).map(c => c.name)).toContain('pause');
    expect(props.setPlayerReady).toHaveBeenCalledTimes(1);
  });

  test('paused state pauses and seeks to the global position', async () => {
    const paused: PlayerState = {
      state: 'paused',
      position: new Date(VIDEO_DATE.getTime() + 45000),
    };
    const {player, props, rerender} = await renderReadyViewer();

    rerender(<Viewer {...props} state={paused} />);
    const lastCalls = calls(player).slice(-2);
    expect(lastCalls[0]).toEqual({name: 'pause'});
    expect(lastCalls[1].name).toBe('seek');
    expect(lastCalls[1].arg).toBeCloseTo(45);
  });

  test('playing state seeks and plays in sync with the global offset', async () => {
    const playing: PlayerState = {
      state: 'playing',
      offset: (VIDEO_DATE.getTime() + 20000 - Date.now()) / 1000,
    };
    const {player, props, rerender} = await renderReadyViewer();

    rerender(<Viewer {...props} state={playing} />);
    expect(calls(player).map(c => c.name)).toEqual(['seek', 'play']);
    expect(player.calls[0].arg).toBeCloseTo(20, 1);
  });

  test('delay change re-seeks including the delay', async () => {
    const paused: PlayerState = {
      state: 'paused',
      position: new Date(VIDEO_DATE.getTime() + 10000),
    };
    const {player, props, rerender} = await renderReadyViewer(paused);

    setDelay('1:30');
    // A new state object is required: componentDidUpdate only reacts when the
    // global state reference or the local delay changes.
    rerender(
      <Viewer
        {...props}
        state={{
          state: 'paused',
          position: new Date(VIDEO_DATE.getTime() + 10000),
        }}
      />
    );

    const lastSeek = calls(player)
      .filter(c => c.name === 'seek')
      .pop();
    expect(lastSeek?.arg).toBeCloseTo(100);
  });
});
