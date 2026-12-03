import { SourceSwitchController } from '../src/utils/source-switch';

const createVideo = () => {
  const element = document.createElement('video');
  let paused = false;
  let time = 0;

  Object.defineProperty(element, 'paused', {
    configurable: true,
    get: () => paused,
  });
  Object.defineProperty(element, 'currentTime', {
    configurable: true,
    get: () => time,
    set: (value: number) => {
      time = value;
    },
  });
  Object.defineProperty(element, 'duration', {
    configurable: true,
    get: () => 120,
  });

  element.play = jest.fn(() => {
    paused = false;

    return Promise.resolve();
  });
  element.pause = jest.fn(() => {
    paused = true;
  });

  return {
    element,
    setPaused: (value: boolean) => {
      paused = value;
    },
    getTime: () => time,
    setTime: (value: number) => {
      time = value;
    },
  };
};

describe('SourceSwitchController', () => {
  it('restores time and resumes only when it was playing', () => {
    const video = createVideo();
    const onSettled = jest.fn();
    const controller = new SourceSwitchController({ onSettled });

    video.setTime(20);
    video.setPaused(false);

    controller.begin(video.element);
    video.setTime(0);
    video.element.dispatchEvent(new Event('canplay'));

    expect(video.getTime()).toBe(20);
    expect(video.element.play).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('does not resume when it was paused', () => {
    const video = createVideo();
    const controller = new SourceSwitchController();

    video.setTime(20);
    video.setPaused(true);

    controller.begin(video.element);
    video.setTime(0);
    video.element.dispatchEvent(new Event('canplay'));

    expect(video.getTime()).toBe(20);
    expect(video.element.play).not.toHaveBeenCalled();
  });

  it('ignores a listener from an outdated generation', () => {
    const video = createVideo();
    const controller = new SourceSwitchController();

    video.setTime(30);
    controller.begin(video.element);
    video.setTime(0);

    // A second switch supersedes the first.
    video.setTime(0);
    controller.begin(video.element);

    // A `canplay` fired from the first switch after the second one started
    // would target the listener that was already removed; firing here must not
    // produce a second restore.
    video.element.dispatchEvent(new Event('canplay'));
    expect(video.getTime()).toBe(30);
    expect(video.element.play).toHaveBeenCalledTimes(1);

    video.element.dispatchEvent(new Event('canplay'));
    expect(video.element.play).toHaveBeenCalledTimes(1);
  });

  it('keeps the snapshot from before the first switch on rapid switches', () => {
    const video = createVideo();
    const controller = new SourceSwitchController();

    video.setTime(42);
    controller.begin(video.element);
    video.setTime(0);

    video.setTime(0);
    controller.begin(video.element);

    video.element.dispatchEvent(new Event('canplay'));

    expect(video.getTime()).toBe(42);
  });

  it('cancels a pending switch and settles the seeking state', () => {
    const video = createVideo();
    const onSettled = jest.fn();
    const controller = new SourceSwitchController({ onSettled });

    video.setTime(10);
    controller.begin(video.element);
    video.setTime(0);

    controller.cancel();

    // A late canplay from the cancelled switch does nothing.
    video.element.dispatchEvent(new Event('canplay'));

    expect(video.getTime()).toBe(0);
    expect(video.element.play).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('settles without restoring when the source errors', () => {
    const video = createVideo();
    const onSettled = jest.fn();
    const controller = new SourceSwitchController({ onSettled });

    video.setTime(10);
    controller.begin(video.element);
    video.setTime(0);
    video.element.dispatchEvent(new Event('error'));

    expect(onSettled).toHaveBeenCalledTimes(1);

    video.element.dispatchEvent(new Event('canplay'));
    expect(video.getTime()).toBe(0);
  });

  it('clamps the restore time to the new duration', () => {
    const video = createVideo();

    video.setTime(300);
    const controller = new SourceSwitchController();
    controller.begin(video.element);
    video.setTime(0);

    video.element.dispatchEvent(new Event('canplay'));

    expect(video.getTime()).toBe(120);
  });
});
