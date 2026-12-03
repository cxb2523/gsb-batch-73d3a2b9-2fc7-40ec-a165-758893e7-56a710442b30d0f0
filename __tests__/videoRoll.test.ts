import { beforeEach, describe, expect, test, beforeAll } from "@rstest/core";
import VideoRoll from "../src/inject/VideoRoll";
import { IRollConfig } from "../src/types/type.d";

/**
 * Minimal Web Audio implementation. `audio-hacker` only needs a handful of
 * node factories plus a couple of params, which is enough to build a real
 * controller against this fake context and inspect its state.
 */
class FakeAudioParam {
  value = 0;

  setTargetAtTime(value: number) {
    this.value = value;
  }
}

class FakeNode {
  connect(_target?: unknown) {
    // no-op
  }

  disconnect() {
    // no-op
  }
}

class FakeGainNode extends FakeNode {
  gain = new FakeAudioParam();
}

class FakeSourceNode extends FakeNode {
  buffer: unknown = null;
  loop = false;

  start(_when?: number) {
    // no-op
  }
}

class FakeDelayNode extends FakeNode {
  delayTime = new FakeAudioParam();
}

class FakeBuffer {
  private data: Float32Array;

  constructor(length: number) {
    this.data = new Float32Array(Math.max(0, length));
  }

  getChannelData() {
    return this.data;
  }
}

class FakeAudioContext {
  static created: FakeAudioContext[] = [];

  state = "suspended";

  sampleRate = 44100;

  currentTime = 0;

  destination = new FakeNode();

  mediaElementSources: unknown[] = [];

  constructor() {
    FakeAudioContext.created.push(this);
  }

  createGain() {
    return new FakeGainNode();
  }

  createBufferSource() {
    return new FakeSourceNode();
  }

  createDelay() {
    return new FakeDelayNode();
  }

  createBuffer(_channels: number, length: number) {
    return new FakeBuffer(length);
  }

  createMediaElementSource(mediaElement: unknown) {
    this.mediaElementSources.push(mediaElement);
    return new FakeNode();
  }

  resume() {
    this.state = "running";
    return Promise.resolve();
  }

  close() {
    this.state = "closed";
    return Promise.resolve();
  }
}

function createFakeVideo(params: Partial<{
  videoWidth: number;
  videoHeight: number;
  offsetWidth: number;
  offsetHeight: number;
}> = {}) {
  const attributes = new Map<string, string>();
  const classes = new Set<string>();
  const dataset: Record<string, string> = {};

  const kebabToCamel = (value: string) =>
    value.replace(/-([a-z])/g, (_all, char: string) => char.toUpperCase());

  const video: any = {
    videoWidth: params.videoWidth ?? 800,
    videoHeight: params.videoHeight ?? 400,
    offsetWidth: params.offsetWidth ?? 800,
    offsetHeight: params.offsetHeight ?? 400,
    readyState: 1,
    muted: false,
    loop: false,
    playbackRate: 1,
    setAttribute(name: string, value: unknown) {
      attributes.set(name, String(value));
      if (name.startsWith("data-")) {
        dataset[kebabToCamel(name.slice("data-".length))] = String(value);
      }
    },
    getAttribute(name: string) {
      return attributes.get(name) ?? null;
    },
    removeAttribute(name: string) {
      attributes.delete(name);
      if (name.startsWith("data-")) {
        delete dataset[kebabToCamel(name.slice("data-".length))];
      }
    },
    classList: {
      add(name: string) {
        classes.add(name);
      },
      remove(name: string) {
        classes.delete(name);
      },
      contains(name: string) {
        return classes.has(name);
      },
    },
    dataset,
  };

  return video;
}

function createFakeDocument() {
  const styleElement = {
    id: "video-roll-deg-scale",
    innerHTML: "",
    setAttribute() {
      // no-op
    },
    remove() {
      // no-op
    },
  };

  const document = {
    title: "fake document",
    getElementById(id: string) {
      return id === "video-roll-deg-scale" ? styleElement : null;
    },
  };

  return { document, styleElement };
}

function createConfig(overrides: Partial<IRollConfig> = {}): IRollConfig {
  return {
    tabId: 1,
    videoNumber: 0,
    url: "https://example.com/watch",
    name: "example",
    flip: "unset",
    scale: { mode: "auto", values: [1, 1] },
    pitch: { on: false, value: 0 },
    volume: 1,
    zoom: 1,
    playbackRate: 1,
    focus: {
      on: false,
      backgroundColor: "rgba(0, 0, 0, 0.8)",
      blur: false,
      rounded: false,
    },
    move: { x: 0, y: 0 },
    deg: 0,
    filter: {
      mode: "unset",
      blur: 0,
      brightness: 1,
      contrast: 100,
      grayscale: 0,
      "hue-rotate": 0,
      invert: 0,
    },
    pictureInPicture: false,
    storeThisTab: true,
    store: false,
    isInit: false,
    loop: false,
    muted: false,
    videoSelector: { defaultDom: "video" },
    isAutoChangeSize: true,
    enable: true,
    document: { title: "" },
    iframes: [],
    ...overrides,
  } as IRollConfig;
}

function resetVideoRoll() {
  VideoRoll.audioController = [];
  VideoRoll.audioVideoControllers = new Map();
  VideoRoll.audioSourceNodes = new WeakMap();
  VideoRoll.audioCtx = null;
  VideoRoll.videoElements = new Set();
  VideoRoll.documents = [];
  VideoRoll.videoList = [];
  VideoRoll.videoNumbers = 0;
  VideoRoll.realVideoPlayer = { width: 0, height: 0, player: null };
  VideoRoll.observer = null;
}

beforeAll(() => {
  (globalThis as any).AudioContext = FakeAudioContext;
});

beforeEach(() => {
  resetVideoRoll();
  FakeAudioContext.created = [];
});

describe("audio graph follows videoElements", () => {
  test("creates one MediaElementSource/controller per video and applies pitch/volume", async () => {
    const v1 = createFakeVideo();
    const v2 = createFakeVideo();

    VideoRoll.setRollConfig(createConfig({ pitch: { on: true, value: 0.5 }, volume: 2 }));
    VideoRoll.setVideo([v1, v2]);

    await VideoRoll.updateAudio();

    const ctx = FakeAudioContext.created[0];

    expect(FakeAudioContext.created.length).toBe(1);
    expect(ctx.mediaElementSources.length).toBe(2);
    expect(VideoRoll.audioVideoControllers.size).toBe(2);
    expect(VideoRoll.audioController.length).toBe(2);

    for (const controller of VideoRoll.audioController) {
      expect(controller.output.gain.value).toBe(2);
      // positive pitch enables the "up" path
      expect(controller.mod3Gain.gain.value).toBe(1);
      expect(controller.mod4Gain.gain.value).toBe(1);
      expect(controller.mod1Gain.gain.value).toBe(0);
      expect(controller.mod2Gain.gain.value).toBe(0);
    }
  });

  test("adds a controller for a video inserted after the audio chain exists", async () => {
    const v1 = createFakeVideo();
    const v2 = createFakeVideo();

    VideoRoll.setRollConfig(createConfig({ pitch: { on: true, value: -0.5 }, volume: 3 }));
    VideoRoll.setVideo([v1]);

    await VideoRoll.updateAudio();
    expect(VideoRoll.audioVideoControllers.size).toBe(1);

    VideoRoll.setVideo([v1, v2]);
    await VideoRoll.updateAudio();

    const ctx = FakeAudioContext.created[0];

    expect(VideoRoll.audioVideoControllers.size).toBe(2);
    expect(VideoRoll.audioController.length).toBe(2);
    expect(ctx.mediaElementSources.length).toBe(2);

    const added = VideoRoll.audioVideoControllers.get(v2 as any)!;
    // the new controller received the current config immediately
    expect(added.output.gain.value).toBe(3);
    expect(added.mod1Gain.gain.value).toBe(1);
    expect(added.mod3Gain.gain.value).toBe(0);
  });

  test("reclaims removed videos and never duplicates a source node", async () => {
    const v1 = createFakeVideo();
    const v2 = createFakeVideo();

    VideoRoll.setRollConfig(createConfig({ volume: 2 }));
    VideoRoll.setVideo([v1, v2]);
    await VideoRoll.updateAudio();

    const ctx = FakeAudioContext.created[0];
    expect(VideoRoll.audioVideoControllers.size).toBe(2);
    expect(ctx.mediaElementSources.length).toBe(2);

    // remove v1: its controller must be released
    VideoRoll.setVideo([v2]);
    await VideoRoll.updateAudio();
    expect(VideoRoll.audioVideoControllers.size).toBe(1);
    expect(VideoRoll.audioVideoControllers.has(v1 as any)).toBe(false);
    expect(VideoRoll.audioController.length).toBe(1);

    // re-insert v1: the cached source is reused, no duplicate creation
    VideoRoll.setVideo([v1, v2]);
    await VideoRoll.updateAudio();
    expect(VideoRoll.audioVideoControllers.size).toBe(2);
    expect(VideoRoll.audioController.length).toBe(2);
    expect(ctx.mediaElementSources.length).toBe(2);
  });

  test("repeated updateAudio keeps the controller count bounded", async () => {
    const v1 = createFakeVideo();
    const v2 = createFakeVideo();

    VideoRoll.setRollConfig(createConfig({ pitch: { on: true, value: 0.3 }, volume: 1.5 }));
    VideoRoll.setVideo([v1, v2]);

    for (let i = 0; i < 5; i++) {
      await VideoRoll.updateAudio();
    }

    expect(FakeAudioContext.created.length).toBe(1);
    expect(VideoRoll.audioController.length).toBe(2);
    expect(VideoRoll.audioVideoControllers.size).toBe(2);
  });
});

describe("stop and re-enable rebuild the audio graph", () => {
  test("stop closes the context and re-enable does not reuse it", async () => {
    const v1 = createFakeVideo();
    const config = createConfig({ pitch: { on: true, value: 0.5 }, volume: 2 });

    VideoRoll.setRollConfig(config);
    VideoRoll.setVideo([v1]);
    await VideoRoll.updateAudio();

    const firstCtx = VideoRoll.audioCtx as FakeAudioContext;
    const firstController = VideoRoll.audioController[0];

    expect(firstCtx).toBe(FakeAudioContext.created[0]);
    expect(firstController).toBeTruthy();

    VideoRoll.stop();

    expect(firstCtx.state).toBe("closed");
    expect(VideoRoll.audioCtx).toBeNull();
    expect(VideoRoll.audioController.length).toBe(0);
    expect(VideoRoll.audioVideoControllers.size).toBe(0);

    // re-enable: same config, videos are rediscovered
    VideoRoll.setRollConfig(config);
    VideoRoll.setVideo([v1]);
    await VideoRoll.updateAudio();

    expect(FakeAudioContext.created.length).toBe(2);
    expect(VideoRoll.audioCtx).toBe(FakeAudioContext.created[1]);
    expect(VideoRoll.audioCtx).not.toBe(firstCtx);
    expect(VideoRoll.audioController.length).toBe(1);
    expect(VideoRoll.audioController[0]).not.toBe(firstController);

    // the current config is applied again on the rebuilt controller
    const rebuilt = VideoRoll.audioController[0];
    expect(rebuilt.output.gain.value).toBe(2);
    expect(rebuilt.mod3Gain.gain.value).toBe(1);
  });

  test("a closed context is never reused even without stop()", async () => {
    const v1 = createFakeVideo();
    const config = createConfig({ volume: 2 });

    VideoRoll.setRollConfig(config);
    VideoRoll.setVideo([v1]);
    await VideoRoll.updateAudio();

    const firstCtx = VideoRoll.audioCtx as FakeAudioContext;
    firstCtx.state = "closed";

    await VideoRoll.updateAudio();

    expect(FakeAudioContext.created.length).toBe(2);
    expect(VideoRoll.audioCtx).not.toBe(firstCtx);
    expect(VideoRoll.audioController.length).toBe(1);
    expect(VideoRoll.audioController[0].output.gain.value).toBe(2);
  });

  test("stop clears markers and a rebuild restores style and audio", async () => {
    const { document, styleElement } = createFakeDocument();
    const v1 = createFakeVideo();

    VideoRoll.documents = [document as any];
    VideoRoll.setRollConfig(createConfig({ deg: 90, pitch: { on: true, value: 0.4 }, volume: 2 }));
    VideoRoll.setVideo([v1]);
    VideoRoll.updateVideo(VideoRoll.getRollConfig());
    await VideoRoll.updateAudio();

    expect(v1.classList.contains("video-roll-deg-scale")).toBe(true);
    expect(v1.dataset.roll).toBe("true");

    VideoRoll.stop();

    // the video is no longer managed: style and marker are cleared
    expect(v1.classList.contains("video-roll-deg-scale")).toBe(false);
    expect(v1.dataset.roll).toBe("false");
    expect(v1.playbackRate).toBe(1);
    expect(VideoRoll.videoElements.size).toBe(0);

    // rebuild: documents/styles are recreated, then the video is re-added
    VideoRoll.documents = [document as any];
    VideoRoll.setRollConfig(createConfig({ deg: 90, pitch: { on: true, value: 0.4 }, volume: 2 }));
    VideoRoll.setVideo([v1]);
    VideoRoll.updateVideo(VideoRoll.getRollConfig());
    await VideoRoll.updateAudio();

    expect(styleElement.innerHTML).toContain("rotate(90deg)");
    expect(v1.classList.contains("video-roll-deg-scale")).toBe(true);
    expect(v1.dataset.roll).toBe("true");
    expect(FakeAudioContext.created.length).toBe(2);
    expect(VideoRoll.audioController.length).toBe(1);
    expect(VideoRoll.audioController[0].output.gain.value).toBe(2);
  });
});

describe("style stays in sync with config and video set", () => {
  test("auto scale is applied from getScaleNumber", () => {
    const { document, styleElement } = createFakeDocument();
    const v1 = createFakeVideo({ videoWidth: 800, videoHeight: 400, offsetWidth: 800, offsetHeight: 400 });

    VideoRoll.documents = [document as any];
    VideoRoll.setRollConfig(createConfig({ deg: 90 }));
    VideoRoll.setVideo([v1]);
    VideoRoll.updateVideo(VideoRoll.getRollConfig());

    expect(styleElement.innerHTML).toContain("rotate(90deg)");
    expect(styleElement.innerHTML).toContain("scale(0.5, 0.5)");
    expect(v1.classList.contains("video-roll-deg-scale")).toBe(true);
    expect(v1.dataset.roll).toBe("true");

    // rotating to 180 recalculates and replaces the previous style
    VideoRoll.updateVideo(createConfig({ deg: 180 }));

    expect(styleElement.innerHTML).toContain("rotate(180deg)");
    expect(styleElement.innerHTML).toContain("scale(1, 1)");
    expect(styleElement.innerHTML).not.toContain("scale(0.5, 0.5)");
  });

  test("custom scale, init and disabled auto scale keep the configured values", () => {
    const { document, styleElement } = createFakeDocument();
    const v1 = createFakeVideo({ videoWidth: 800, videoHeight: 400, offsetWidth: 800, offsetHeight: 400 });

    VideoRoll.documents = [document as any];
    VideoRoll.setVideo([v1]);

    // custom mode wins over auto
    VideoRoll.updateVideo(createConfig({
      deg: 90,
      scale: { mode: "custom", values: [2, 0.5] },
    }));
    expect(styleElement.innerHTML).toContain("scale(2, 0.5)");

    // while initializing, the configured scale values are kept
    VideoRoll.updateVideo(createConfig({
      deg: 90,
      isInit: true,
      scale: { mode: "auto", values: [1.2, 1.2] },
    }));
    expect(styleElement.innerHTML).toContain("scale(1.2, 1.2)");

    // auto resize disabled: no getScaleNumber computation
    VideoRoll.updateVideo(createConfig({
      deg: 90,
      isAutoChangeSize: false,
      scale: { mode: "auto", values: [1.5, 1] },
    }));
    expect(styleElement.innerHTML).toContain("scale(1.5, 1)");
  });

  test("unchecked videos lose their rotate style and a new video picks it up", () => {
    const { document, styleElement } = createFakeDocument();
    const v1 = createFakeVideo({ videoWidth: 800, videoHeight: 400, offsetWidth: 800, offsetHeight: 400 });
    const v2 = createFakeVideo({ videoWidth: 800, videoHeight: 400, offsetWidth: 800, offsetHeight: 400 });

    VideoRoll.documents = [document as any];
    VideoRoll.setRollConfig(createConfig({ deg: 90 }));
    VideoRoll.setVideo([v1]);
    VideoRoll.updateVideo(VideoRoll.getRollConfig());
    expect(v1.classList.contains("video-roll-deg-scale")).toBe(true);

    // uncheck v1
    v1.dataset.rollCheck = "false";
    VideoRoll.updateVideo(VideoRoll.getRollConfig());
    expect(v1.classList.contains("video-roll-deg-scale")).toBe(false);
    expect(v1.dataset.roll).toBe("false");

    // a newly inserted video gets the class/marker without a config change
    VideoRoll.setVideo([v1, v2]);
    expect(v2.classList.contains("video-roll-deg-scale")).toBe(true);
    expect(v2.dataset.roll).toBe("true");
    expect(styleElement.innerHTML).toContain("rotate(90deg)");
    // v1 stays unchecked
    expect(v1.classList.contains("video-roll-deg-scale")).toBe(false);
    expect(v1.dataset.roll).toBe("false");
  });

  test("switching the active video re-syncs the style", () => {
    const { document, styleElement } = createFakeDocument();
    const horizontal = createFakeVideo({ videoWidth: 800, videoHeight: 400, offsetWidth: 800, offsetHeight: 400 });
    const vertical = createFakeVideo({ videoWidth: 400, videoHeight: 800, offsetWidth: 800, offsetHeight: 400 });

    VideoRoll.documents = [document as any];
    VideoRoll.setRollConfig(createConfig({ deg: 90 }));
    VideoRoll.setVideo([horizontal]);
    VideoRoll.updateVideo(VideoRoll.getRollConfig());
    expect(styleElement.innerHTML).toContain("scale(0.5, 0.5)");

    // vertical video becomes the real player, scale must follow it
    VideoRoll.setVideo([vertical]);
    expect(VideoRoll.realVideoPlayer.player).toBe(vertical);
    VideoRoll.updateVideo(VideoRoll.getRollConfig());
    expect(styleElement.innerHTML).toContain("scale(2, 2)");
    expect(vertical.classList.contains("video-roll-deg-scale")).toBe(true);
    // the removed horizontal video was unregistered
    expect(VideoRoll.videoElements.has(horizontal as any)).toBe(false);
  });
});
