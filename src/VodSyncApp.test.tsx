import React from 'react';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {VodSyncApp} from './components/VodSyncApp/VodSyncApp';
import {PlayerStateBuffering} from './types';
import {FakeTwitchPlayer, installFakeTwitch} from './test-support/fakeTwitch';
import {twitchVideoResponse} from './test-support/fakeFetch';

const START_1 = '2026-01-01T10:00:00.000Z';
// Second stream starts slightly later (the common "different delay" case),
// but both still cover the midpoint used by the timeline-click tests.
const START_2 = '2026-01-01T10:15:00.000Z';

let originalHash: string;

beforeEach(() => {
  originalHash = window.location.hash;
  window.location.hash = '#access_token=test-token';
  installFakeTwitch();
  jest
    .spyOn(
      globalThis as unknown as {
        fetch: (...args: unknown[]) => Promise<unknown>;
      },
      'fetch'
    )
    .mockImplementation(async (urlArg: unknown) => {
      const url = String(urlArg);
      const match = url.match(/id=([0-9]+)/);
      const video = match ? Number(match[1]) : 0;
      const createdAt = video === 100 ? START_1 : START_2;
      return {
        status: 200,
        json: async () => twitchVideoResponse(video, createdAt, '1h0m0s'),
      };
    });
});

afterEach(() => {
  window.location.hash = originalHash;
  jest.restoreAllMocks();
});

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

function fillVideo(index: number, video: number) {
  const inputs = screen.getAllByPlaceholderText(
    'Twitch video URL'
  ) as HTMLInputElement[];
  typeInto(inputs[index], String(video));
  const watchButtons = screen.getAllByDisplayValue('Watch');
  fireEvent.click(watchButtons[index]);
}

async function setupTwoVideos() {
  const view = render(<VodSyncApp />);
  // Pick each video separately: submitting the first picker replaces it with
  // the player view, so the picker indices change between the two picks.
  fillVideo(0, 100);
  await waitFor(() =>
    expect(FakeTwitchPlayer.instances).toHaveLength(1)
  );
  fillVideo(0, 200);
  await waitFor(() =>
    expect(FakeTwitchPlayer.instances).toHaveLength(2)
  );
  for (const player of FakeTwitchPlayer.instances) {
    player.calls.length = 0;
  }
  return view;
}

function clickTimelineMiddle() {
  const timeline = screen.getByTestId('timeline');
  // jsdom lays nothing out, so getBoundingClientRect() is all zeros; give
  // the click handler real geometry to compute a ratio from.
  jest.spyOn(timeline, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 1000,
    bottom: 100,
    width: 1000,
    height: 100,
    toJSON: () => ({}),
  });
  fireEvent.click(timeline, {clientX: 500});
}

function completeBuffering(players: FakeTwitchPlayer[]) {
  // Each embed event needs its own act() so the global state transition
  // (buffering -> playing) is flushed between viewers.
  for (const player of players) {
    act(() => {
      player.emit(FakeTwitchPlayer.PLAYING);
    });
  }
}

describe('global playback synchronization', () => {
  test('timeline seek buffers all viewers then plays them in sync', async () => {
    await setupTwoVideos();
    const [player1, player2] = FakeTwitchPlayer.instances;

    clickTimelineMiddle();

    // Both players received seek then play, in that order
    for (const player of [player1, player2]) {
      expect(player.calls.map(c => c.name).slice(0, 2)).toEqual([
        'seek',
        'play',
      ]);
    }

    // Both embeds signal they are playing: they pause until everybody ready
    completeBuffering([player1, player2]);
    expect(player1.calls.map(c => c.name)).toContain('pause');
    expect(player2.calls.map(c => c.name)).toContain('pause');

    // Once every viewer is ready, each player's last commands are a seek
    // followed by a play, from the single global playing state
    await waitFor(() =>
      expect(player1.calls.map(c => c.name).slice(-2)).toEqual([
        'seek',
        'play',
      ])
    );
    await waitFor(() =>
      expect(player2.calls.map(c => c.name).slice(-2)).toEqual([
        'seek',
        'play',
      ])
    );

    // Both seeks target the same global instant (~10:37:30, the midpoint of
    // the union), differing only by each stream's own start time
    const seek1 =
      player1.calls.filter(c => c.name === 'seek').pop()?.arg ?? 0;
    const seek2 =
      player2.calls.filter(c => c.name === 'seek').pop()?.arg ?? 0;
    expect(seek1).toBeCloseTo(2250, 0);
    expect(seek2).toBeCloseTo(1350, 0);
    // Same instant expressed in each stream's local timeline
    expect(seek1 - seek2).toBeCloseTo(900, 0);
  });

  test('pause button pauses every player, play resumes every player', async () => {
    await setupTwoVideos();
    const [player1, player2] = FakeTwitchPlayer.instances;

    clickTimelineMiddle();
    completeBuffering([player1, player2]);
    await screen.findByDisplayValue('pause');
    for (const player of [player1, player2]) {
      player.calls.length = 0;
    }

    fireEvent.click(screen.getByDisplayValue('pause'));
    expect(player1.calls.map(c => c.name)).toContain('pause');
    expect(player2.calls.map(c => c.name)).toContain('pause');
    expect(screen.getByDisplayValue('play')).toBeInTheDocument();

    fireEvent.click(screen.getByDisplayValue('play'));
    await waitFor(() =>
      expect(player1.calls.map(c => c.name).slice(-2)).toEqual([
        'seek',
        'play',
      ])
    );
    expect(player2.calls.map(c => c.name).slice(-2)).toEqual([
      'seek',
      'play',
    ]);
  });
});

describe('buffering set boundaries', () => {
  test('a viewer reset during buffering is removed from the set instead of blocking the group', async () => {
    await setupTwoVideos();
    const [player1, player2] = FakeTwitchPlayer.instances;

    clickTimelineMiddle();

    // Only the first player gets ready
    act(() => {
      player1.emit(FakeTwitchPlayer.PLAYING);
    });
    expect(screen.getByDisplayValue('pause')).toBeInTheDocument();

    // Reset the second viewer while buffering is still in progress
    const resetButtons = screen.getAllByDisplayValue('Reset');
    fireEvent.click(resetButtons[1]);
    expect(player2.destroyed).toBe(true);

    // The group must leave buffering on its own and resume in sync
    await screen.findByDisplayValue('pause');
    expect(player1.calls.map(c => c.name).slice(-2)).toEqual([
      'seek',
      'play',
    ]);
  });

  test('removing a viewer during buffering drains the set and unblocks playback', async () => {
    await setupTwoVideos();
    const [player1, player2] = FakeTwitchPlayer.instances;

    clickTimelineMiddle();
    act(() => {
      player1.emit(FakeTwitchPlayer.PLAYING);
    });

    // Shrink from two viewers to one before the second is ready
    fireEvent.click(screen.getByDisplayValue('-'));
    expect(player2.destroyed).toBe(true);

    await screen.findByDisplayValue('pause');
    expect(player1.calls.map(c => c.name).slice(-2)).toEqual([
      'seek',
      'play',
    ]);
  });

  test('seek and ready callbacks never mutate the set held in state', async () => {
    const instanceRef = React.createRef<VodSyncApp>();
    render(<VodSyncApp ref={instanceRef} />);
    const instance = instanceRef.current;
    expect(instance).toBeInstanceOf(VodSyncApp);
    if (!instance) {
      return;
    }

    // Give the app two videos directly so the buffering set has members
    const video1 = {
      startDate: new Date(START_1),
      duration: 3600,
    };
    const video2 = {
      startDate: new Date(START_2),
      duration: 3600,
    };
    act(() => {
      instance.setVideoInfo(0, video1);
      instance.setVideoInfo(1, video2);
    });

    const seekPosition = new Date('2026-01-01T10:30:00.000Z');
    act(() => {
      instance.handleSeek(seekPosition);
    });
    const firstState = instance.state.playerState as PlayerStateBuffering;
    expect(firstState.state).toBe('buffering');
    const snapshot = Array.from(firstState.videosBuffering);

    // Ready for viewer 0 must leave the previous state object untouched
    act(() => {
      instance.handlePlayerReady(0);
    });
    expect(Array.from(firstState.videosBuffering)).toEqual(snapshot);

    const secondState = instance.state
      .playerState as PlayerStateBuffering;
    expect(secondState).not.toBe(firstState);
    expect(secondState.videosBuffering).not.toBe(firstState.videosBuffering);
    expect(Array.from(secondState.videosBuffering)).toEqual([1]);

    // Resetting viewer 1 also removes it without touching old state objects
    act(() => {
      instance.setVideoInfo(1, undefined);
    });
    expect(Array.from(secondState.videosBuffering)).toEqual([1]);
    expect(instance.state.playerState.state).toBe('playing');
  });
});

describe('lifecycle cleanup', () => {
  test('unmount clears the interval, removes the resize listener and destroys players', async () => {
    const clearIntervalSpy = jest.spyOn(window, 'clearInterval');
    const removeListenerSpy = jest.spyOn(window, 'removeEventListener');
    const addListenerSpy = jest.spyOn(window, 'addEventListener');

    const {unmount} = await setupTwoVideos();
    const players = FakeTwitchPlayer.instances.slice();

    unmount();

    for (const player of players) {
      expect(player.destroyed).toBe(true);
    }
    expect(clearIntervalSpy).toHaveBeenCalled();
    const resizeAdd = addListenerSpy.mock.calls.find(
      call => call[0] === 'resize'
    );
    expect(resizeAdd).toBeDefined();
    const resizeHandler = resizeAdd?.[1];
    expect(
      removeListenerSpy.mock.calls.some(
        call => call[0] === 'resize' && call[1] === resizeHandler
      )
    ).toBe(true);
  });
});
