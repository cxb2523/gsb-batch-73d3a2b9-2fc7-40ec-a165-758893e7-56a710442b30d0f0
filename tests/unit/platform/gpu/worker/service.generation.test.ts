import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startWorkerRendererService, type WorkerRendererServiceScope } from '../../../../../src/platform/gpu/worker/service';
import {
  createWorkerMessage,
  WorkerMessageType,
  WorkerResponseType
} from '../../../../../src/platform/gpu/worker/protocol';
import type { RenderPreset } from '../../../../../src/platform/gpu/domain/types';

const defaultPreset = {
  id: 'vibrant',
  name: 'Vibrant',
  description: 'Brightened color and contrast',
  unsharp: {
    enabled: false,
    strength: 0,
    radius: 1.0,
    threshold: 0.2
  },
  color: {
    enabled: true,
    gamma: 1.0,
    saturation: 1.0,
    greenBias: 0,
    brightness: 1.4,
    contrast: 1.0
  },
  crt: {
    enabled: false,
    scanlineStrength: 0,
    pixelMaskStrength: 0,
    bloomStrength: 0,
    curvature: 0,
    vignetteStrength: 0
  }
};

const { mockCreateGpuRenderer, mockResolvePreset } = vi.hoisted(() => {
  return {
    mockCreateGpuRenderer: vi.fn(),
    mockResolvePreset: vi.fn()
  };
});

vi.mock('../../../../../src/platform/gpu/application/renderer.service', () => ({
  createGpuRenderer: mockCreateGpuRenderer
}));

vi.mock('../../../../../src/platform/gpu/application/catalog', () => ({
  resolvePreset: mockResolvePreset
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createRendererMock(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    backend: 'webgpu',
    renderFrame: vi.fn(),
    resize: vi.fn(),
    captureFrame: vi.fn(),
    getStats: vi.fn(() => ({ fps: 1, frameTime: 1 })),
    dispose: vi.fn(() => Promise.resolve()),
    setPreset: vi.fn(),
    setBrightness: vi.fn(),
    ...overrides
  };
}

function createWorkerScopeHarness() {
  const postedMessages: Array<{ message: unknown; transfer: Transferable[] | undefined }> = [];
  const scope: WorkerRendererServiceScope = {
    onmessage: null,
    postMessage: vi.fn((message, transfer) => {
      postedMessages.push({ message, transfer });
    }),
    close: vi.fn()
  };

  startWorkerRendererService(scope);

  return {
    scope,
    postedMessages,
    closeMock: scope.close as ReturnType<typeof vi.fn>
  };
}

async function sendWorkerMessage(scope: WorkerRendererServiceScope, message: unknown): Promise<unknown> {
  const result = scope.onmessage?.({ data: message } as MessageEvent<unknown>);
  if (result && typeof result.then === 'function') {
    return result;
  }
  return undefined;
}

function configPayload() {
  return {
    nativeWidth: 160,
    nativeHeight: 144,
    targetWidth: 640,
    targetHeight: 576,
    scaleFactor: 4,
    backend: 'webgpu' as const,
    presetId: 'vibrant'
  };
}

function createBitmap(id = 'frame') {
  return {
    id,
    close: vi.fn()
  } as unknown as ImageBitmap;
}

function createOnePixelCanvasFixture() {
  return {
    width: 1,
    height: 1,
    getContext: vi.fn()
  } as unknown as OffscreenCanvas;
}

function initMessage(canvas = createOnePixelCanvasFixture()) {
  return createWorkerMessage(WorkerMessageType.INIT, {
    canvas,
    config: configPayload()
  });
}

function frameMessage(bitmap: ImageBitmap) {
  return createWorkerMessage(WorkerMessageType.FRAME, { imageBitmap: bitmap });
}

function responseTypes(harness: ReturnType<typeof createWorkerScopeHarness>): string[] {
  return harness.postedMessages.map(
    (entry) => (entry.message as { type: string }).type
  );
}

function flushMicrotasks(times = 1): Promise<void> {
  let chain = Promise.resolve();
  for (let i = 0; i < times; i += 1) {
    chain = chain.then(() => undefined);
  }
  return chain;
}

describe('worker service generation semantics', () => {
  beforeEach(() => {
    mockResolvePreset.mockReturnValue(defaultPreset);
    mockCreateGpuRenderer.mockReset();
  });

  it('drops FRAMEs tagged with a generation that a re-INIT has already superseded', async () => {
    const firstRenderer = createRendererMock();
    const secondInitDeferred = deferred<unknown>();
    const secondRenderer = createRendererMock();
    mockCreateGpuRenderer
      .mockResolvedValueOnce(firstRenderer)
      .mockImplementationOnce(() => secondInitDeferred.promise)
      .mockResolvedValueOnce(secondRenderer);

    const harness = createWorkerScopeHarness();
    await sendWorkerMessage(harness.scope, initMessage());
    expect(responseTypes(harness)).toContain(WorkerResponseType.READY);

    // Re-initialization (generation 2) starts and remains in flight while its
    // renderer is being created.
    const reinitPromise = sendWorkerMessage(harness.scope, initMessage());
    await flushMicrotasks();

    // A frame queued behind the in-flight INIT still carries generation 1.
    const staleBitmap = createBitmap('stale-frame');
    const framePromise = sendWorkerMessage(harness.scope, frameMessage(staleBitmap));

    secondInitDeferred.resolve(secondRenderer);
    await Promise.all([reinitPromise, framePromise]);

    // The stale frame never reached either renderer.
    expect(firstRenderer.renderFrame).not.toHaveBeenCalled();
    expect(secondRenderer.renderFrame).not.toHaveBeenCalled();
    // Its bitmap is closed exactly once by the drop path.
    expect((staleBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
    // Only the two READY messages exist; no FRAME_RENDERED for the dead frame.
    expect(responseTypes(harness)).toEqual([
      WorkerResponseType.READY,
      WorkerResponseType.READY
    ]);

    // A frame arriving after re-init completes runs on the new renderer.
    const freshBitmap = createBitmap('fresh-frame');
    await sendWorkerMessage(harness.scope, frameMessage(freshBitmap));
    expect(secondRenderer.renderFrame).toHaveBeenCalledWith(freshBitmap);
    expect(responseTypes(harness)).toContain(WorkerResponseType.FRAME_RENDERED);
    expect((freshBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
  });

  it('drops a frame whose in-flight capture resolves after re-initialization superseded its generation', async () => {
    const firstRenderer = createRendererMock();
    const secondRenderer = createRendererMock();
    const captureDeferred = deferred<ImageBitmap>();
    firstRenderer.captureFrame.mockReturnValue(captureDeferred.promise);
    mockCreateGpuRenderer
      .mockResolvedValueOnce(firstRenderer)
      .mockResolvedValueOnce(secondRenderer);

    const harness = createWorkerScopeHarness();
    await sendWorkerMessage(harness.scope, initMessage());
    await sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.REQUEST_CAPTURE)
    );

    const frameBitmap = createBitmap('capturing-frame');
    const framePromise = sendWorkerMessage(harness.scope, frameMessage(frameBitmap));
    await flushMicrotasks();

    // Re-init lands while the frame is awaiting captureFrame().
    const reinitPromise = sendWorkerMessage(harness.scope, initMessage());

    const capturedForDeadSession = createBitmap('dead-capture');
    captureDeferred.resolve(capturedForDeadSession);

    await Promise.all([framePromise, reinitPromise]);

    // The bitmap produced for the dead generation is closed, never handed out.
    expect((capturedForDeadSession as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
    // The incoming frame bitmap is still released by the frame handler.
    expect((frameBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness)).not.toContain(WorkerResponseType.CAPTURE_READY);
    expect(responseTypes(harness)).not.toContain(WorkerResponseType.FRAME_RENDERED);
  });

  it('reports INIT_FAILED and stays uninitialized when renderer creation rejects', async () => {
    const failure = new Error('webgpu adapter unavailable');
    mockCreateGpuRenderer.mockRejectedValueOnce(failure);

    const harness = createWorkerScopeHarness();
    await sendWorkerMessage(harness.scope, initMessage());

    const errorMessage = harness.postedMessages.find(
      (entry) => (entry.message as { type: string }).type === WorkerResponseType.ERROR
    )?.message as { type: string; payload: { code: string; message: string } } | undefined;

    expect(errorMessage?.payload.code).toBe('INIT_FAILED');
    expect(errorMessage?.payload.message).toBe('webgpu adapter unavailable');
    expect(responseTypes(harness)).not.toContain(WorkerResponseType.READY);

    // The session stays uninitialized: a frame is dropped and its bitmap closed.
    const afterFailureBitmap = createBitmap('after-failure');
    await sendWorkerMessage(harness.scope, frameMessage(afterFailureBitmap));
    expect((afterFailureBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness)).not.toContain(WorkerResponseType.FRAME_RENDERED);

    // A later successful INIT recovers the session.
    const recoveredRenderer = createRendererMock();
    mockCreateGpuRenderer.mockResolvedValueOnce(recoveredRenderer);
    await sendWorkerMessage(harness.scope, initMessage());
    expect(responseTypes(harness)).toContain(WorkerResponseType.READY);
  });

  it('disposes a renderer that finished building after its INIT generation was superseded', async () => {
    const firstInitDeferred = deferred<unknown>();
    const supersedingRenderer = createRendererMock();
    const lateRenderer = createRendererMock();

    mockCreateGpuRenderer
      .mockImplementationOnce(() => firstInitDeferred.promise)
      .mockResolvedValueOnce(supersedingRenderer)
      .mockResolvedValueOnce(lateRenderer);

    const harness = createWorkerScopeHarness();

    const firstInit = sendWorkerMessage(harness.scope, initMessage());
    // A second INIT supersedes the first while the first renderer is still building.
    const secondInit = sendWorkerMessage(harness.scope, initMessage());
    await flushMicrotasks();
    firstInitDeferred.resolve(lateRenderer);
    await Promise.all([firstInit, secondInit]);

    // The late renderer never becomes active and must be disposed.
    expect(lateRenderer.dispose).toHaveBeenCalledTimes(1);
    // Only the superseding session reports READY (once), never the stale one.
    const readyCount = responseTypes(harness).filter((type) => type === WorkerResponseType.READY).length;
    expect(readyCount).toBe(1);

    const frameBitmap = createBitmap('post-supersede');
    await sendWorkerMessage(harness.scope, frameMessage(frameBitmap));
    expect(supersedingRenderer.renderFrame).toHaveBeenCalledWith(frameBitmap);
  });

  it('rejects frame, resize, preset and brightness commands after RELEASE and closes frame bitmaps', async () => {
    const renderer = createRendererMock();
    mockCreateGpuRenderer.mockResolvedValue(renderer);

    const harness = createWorkerScopeHarness();
    await sendWorkerMessage(harness.scope, initMessage());
    await sendWorkerMessage(harness.scope, createWorkerMessage(WorkerMessageType.RELEASE));
    expect(responseTypes(harness)).toContain(WorkerResponseType.RELEASED);

    const releasedFrameBitmap = createBitmap('after-release');
    await sendWorkerMessage(harness.scope, frameMessage(releasedFrameBitmap));

    expect(renderer.renderFrame).not.toHaveBeenCalled();
    expect((releasedFrameBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness)).not.toContain(WorkerResponseType.FRAME_RENDERED);

    await sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.RESIZE, { width: 10, height: 10, scaleFactor: 1 })
    );
    await sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.SET_BRIGHTNESS, { brightness: 2.5 })
    );
    await sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.SET_PRESET, {
        presetId: 'vibrant',
        preset: defaultPreset as unknown as RenderPreset
      })
    );

    expect(renderer.resize).not.toHaveBeenCalled();
    expect(renderer.setBrightness).not.toHaveBeenCalled();
    expect(renderer.setPreset).not.toHaveBeenCalled();
  });

  it('invalidates in-flight frames and queued capture bitmaps when RELEASE interleaves with rendering', async () => {
    const renderer = createRendererMock();
    const captureDeferred = deferred<ImageBitmap>();
    renderer.captureFrame.mockReturnValue(captureDeferred.promise);
    renderer.dispose.mockImplementation(() => Promise.resolve());
    mockCreateGpuRenderer.mockResolvedValue(renderer);

    const harness = createWorkerScopeHarness();
    await sendWorkerMessage(harness.scope, initMessage());
    await sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.REQUEST_CAPTURE)
    );

    const frameBitmap = createBitmap('in-flight-on-release');
    const framePromise = sendWorkerMessage(harness.scope, frameMessage(frameBitmap));
    await flushMicrotasks();

    const releasePromise = sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.RELEASE)
    );
    const capturedBitmap = createBitmap('capture-on-release');
    captureDeferred.resolve(capturedBitmap);

    await Promise.all([framePromise, releasePromise]);

    expect((frameBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
    expect((capturedBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
    expect(responseTypes(harness)).not.toContain(WorkerResponseType.CAPTURE_READY);
    expect(responseTypes(harness)).toContain(WorkerResponseType.RELEASED);
    expect(renderer.dispose).toHaveBeenCalled();
  });

  it('accepts no render commands after DESTROY and closes late frame bitmaps', async () => {
    const renderer = createRendererMock();
    mockCreateGpuRenderer.mockResolvedValue(renderer);

    const harness = createWorkerScopeHarness();
    await sendWorkerMessage(harness.scope, initMessage());
    await sendWorkerMessage(harness.scope, createWorkerMessage(WorkerMessageType.DESTROY));

    expect(responseTypes(harness)).toContain(WorkerResponseType.DESTROYED);
    expect(harness.closeMock).toHaveBeenCalledTimes(1);

    const lateBitmap = createBitmap('after-destroy');
    await sendWorkerMessage(harness.scope, frameMessage(lateBitmap));
    expect((lateBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);

    // Late lifecycle/render commands produce no further worker responses.
    const messageCountBefore = harness.postedMessages.length;
    await sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.SET_BRIGHTNESS, { brightness: 1 })
    );
    await sendWorkerMessage(harness.scope, createWorkerMessage(WorkerMessageType.RELEASE));
    expect(harness.postedMessages).toHaveLength(messageCountBefore);
    expect(renderer.renderFrame).not.toHaveBeenCalled();
  });

  it('never emits RELEASED after DESTROYED when DESTROY interleaves with an in-flight RELEASE', async () => {
    const disposeDeferred = deferred<void>();
    const renderer = createRendererMock({
      dispose: vi.fn(() => disposeDeferred.promise)
    });
    mockCreateGpuRenderer.mockResolvedValue(renderer);

    const harness = createWorkerScopeHarness();
    await sendWorkerMessage(harness.scope, initMessage());

    // RELEASE starts and blocks inside the renderer disposal.
    const releasePromise = sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.RELEASE)
    );
    await flushMicrotasks();

    // DESTROY is dispatched while the disposal is still in flight; it joins the
    // same disposal instead of racing a second one.
    const destroyPromise = sendWorkerMessage(
      harness.scope,
      createWorkerMessage(WorkerMessageType.DESTROY)
    );

    disposeDeferred.resolve();
    await Promise.all([releasePromise, destroyPromise]);

    const types = responseTypes(harness);
    expect(types).toContain(WorkerResponseType.DESTROYED);
    // The terminal response must be DESTROYED, with no trailing RELEASED.
    expect(types.at(-1)).toBe(WorkerResponseType.DESTROYED);
    expect(types).not.toContain(WorkerResponseType.RELEASED);
    expect(harness.closeMock).toHaveBeenCalledTimes(1);
    // The renderer disposal ran exactly once despite two lifecycle commands.
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
  });

  it('never double-closes a bitmap transferred with CAPTURE_READY', async () => {
    const renderer = createRendererMock();
    const transferredBitmap = createBitmap('transferred-capture');
    renderer.captureFrame.mockResolvedValue(transferredBitmap);
    mockCreateGpuRenderer.mockResolvedValue(renderer);

    const harness = createWorkerScopeHarness();
    await sendWorkerMessage(harness.scope, initMessage());
    await sendWorkerMessage(harness.scope, createWorkerMessage(WorkerMessageType.CAPTURE));

    const captureEntry = harness.postedMessages.find(
      (entry) => (entry.message as { type: string }).type === WorkerResponseType.CAPTURE_READY
    );
    expect(captureEntry).toBeDefined();
    expect(captureEntry?.transfer).toEqual([transferredBitmap]);
    // Transferred ownership means the worker must not close the bitmap itself.
    expect((transferredBitmap as unknown as { close: ReturnType<typeof vi.fn> }).close).not.toHaveBeenCalled();
  });
});
