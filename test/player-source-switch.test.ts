import { renderPlayer, MP4_SOURCES } from './helpers/render-player';

/**
 * These tests exercise the source-switch path of the Player component with a
 * controllable fake media element (see `helpers/fake-video.ts`).
 */
describe('Player source switching', () => {
  it('restores the previous position and keeps playing after a quality switch', () => {
    const harness = renderPlayer({
      sources: MP4_SOURCES,
      currentQuality: '1080p',
      playing: true,
    });

    try {
      harness.video.element.currentTime = 42;
      expect(harness.video.paused).toBe(false);

      harness.setCurrentQuality('720p');

      // New source loading resets the element to the beginning.
      expect(harness.element.src).toBe('video-720.mp4');
      expect(harness.element.currentTime).toBe(0);

      harness.video.emitCanPlay();

      expect(harness.element.currentTime).toBe(42);
      // Was playing before the switch, so it resumes exactly once.
      expect(harness.element.play).toHaveBeenCalledTimes(1);
      expect(harness.video.paused).toBe(false);
    } finally {
      harness.unmount();
    }
  });

  it('does not resume playback if the video was paused before the switch', () => {
    const harness = renderPlayer({
      sources: MP4_SOURCES,
      currentQuality: '1080p',
      playing: false,
    });

    try {
      harness.video.element.currentTime = 30;

      harness.setCurrentQuality('720p');
      harness.video.emitCanPlay();

      expect(harness.element.currentTime).toBe(30);
      expect(harness.element.play).not.toHaveBeenCalled();
      expect(harness.video.paused).toBe(true);
    } finally {
      harness.unmount();
    }
  });

  it('keeps the pause state after the user seeks while paused', () => {
    const harness = renderPlayer({
      sources: MP4_SOURCES,
      currentQuality: '1080p',
      playing: true,
    });

    try {
      // User drags the progress bar: the browser pauses while seeking.
      harness.element.pause();
      harness.video.element.currentTime = 75;

      harness.setCurrentQuality('360p');
      harness.video.emitCanPlay();

      expect(harness.element.currentTime).toBe(75);
      expect(harness.element.play).not.toHaveBeenCalled();
      expect(harness.video.paused).toBe(true);
    } finally {
      harness.unmount();
    }
  });

  it('restores once when quality is switched several times quickly', () => {
    const harness = renderPlayer({
      sources: MP4_SOURCES,
      currentQuality: '1080p',
      playing: true,
    });

    try {
      harness.video.element.currentTime = 42;

      // First switch: new source starts loading (and resets currentTime).
      harness.setCurrentQuality('720p');
      expect(harness.element.currentTime).toBe(0);

      // Second switch before the first source ever fired `canplay`.
      harness.setCurrentQuality('360p');
      expect(harness.element.src).toBe('video-360.mp4');

      harness.video.emitCanPlay();

      // The snapshot from before the *first* switch is used, not 0.
      expect(harness.element.currentTime).toBe(42);
      expect(harness.element.play).toHaveBeenCalledTimes(1);

      // A leftover listener from the first switch must not fire again.
      harness.video.emitCanPlay();
      expect(harness.element.play).toHaveBeenCalledTimes(1);
    } finally {
      harness.unmount();
    }
  });

  it('ignores a stale canplay listener after `sources` is replaced', () => {
    const harness = renderPlayer({
      sources: MP4_SOURCES,
      currentQuality: '1080p',
      playing: true,
    });

    try {
      harness.video.element.currentTime = 42;
      harness.setCurrentQuality('720p');

      // While waiting for the 720p source, the consumer swaps `sources`.
      const replacement = [
        { file: 'new-1080.mp4', label: '1080p' },
        { file: 'new-720.mp4', label: '720p' },
      ];

      harness.setSources(replacement);

      // The old switch was cancelled and its listener removed.
      harness.video.emitCanPlay();

      expect(harness.element.currentTime).toBe(0);
      expect(harness.element.play).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }
  });

  it('clears the seeking state when the new source fails to load', () => {
    const harness = renderPlayer({
      sources: MP4_SOURCES,
      currentQuality: '1080p',
      playing: true,
    });

    try {
      harness.video.element.currentTime = 42;
      harness.setCurrentQuality('720p');

      harness.video.emitError();

      expect(
        harness.seekingUpdates.filter((value) => value === false).length
      ).toBeGreaterThan(0);

      // A later canplay from the failed switch must not touch the time.
      harness.video.emitCanPlay();
      expect(harness.element.currentTime).toBe(0);
      expect(harness.element.play).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }
  });

  it('does not reload the already active source', () => {
    const harness = renderPlayer({
      sources: MP4_SOURCES,
      currentQuality: '1080p',
      playing: true,
    });

    try {
      harness.video.element.currentTime = 12;
      const loadCallsBefore = (harness.element.load as jest.Mock).mock.calls
        .length;

      // Selecting the quality that is already loaded is a no-op.
      harness.setCurrentQuality('1080p');

      expect(harness.element.currentTime).toBe(12);
      expect((harness.element.load as jest.Mock).mock.calls.length).toBe(
        loadCallsBefore
      );
    } finally {
      harness.unmount();
    }
  });
});
