import { resolvePreset } from '../application/catalog';
import { createGpuRenderer } from '../application/renderer.service';
import { detectWorkerGpuCapabilities } from '../infrastructure/capabilities.worker';
import type { RenderCanvas, RenderPipeline, RenderPreset, RenderStats } from '../domain/types';
import {
  WorkerMessageType,
  WorkerResponseType,
  createWorkerResponse,
  isValidWorkerMessage,
  isWorkerRenderBackend,
  type FramePayload,
  type InitPayload,
  type PresetPayload,
  type ResizePayload,
  type WorkerErrorPayload,
  type WorkerRenderBackend,
  type WorkerRendererConfig
} from './protocol';

export type WorkerRendererServiceScope = {
  onmessage: ((event: MessageEvent<unknown>) => void | Promise<void>) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  close(): void;
};

type WorkerRendererPipelineOptions = {
  canvas: RenderCanvas;
  backend?: WorkerRenderBackend;
  nativeSize: readonly [number, number];
  outputSize: readonly [number, number];
  preset?: RenderPreset;
};

type WorkerRendererPipeline = {
  backend: WorkerRenderBackend;
  render: (source: TexImageSource) => void;
  resize: (width: number, height: number) => void;
  captureFrame: () => Promise<ImageBitmap>;
  getStats: () => RenderStats;
  dispose: () => Promise<void>;
  setPreset: (preset: RenderPreset) => void;
  setBrightness: (value: number) => void;
};

type WorkerRenderer = {
  config: WorkerRendererConfig;
  pipeline: WorkerRendererPipeline;
  render(imageBitmap: ImageBitmap): void;
  setPreset(preset: RenderPreset): void;
  resize(width: number, height: number, scaleFactor: number): void;
  captureFrame(): Promise<ImageBitmap>;
  getStats(): {
    fps: number;
    frameTime: number;
    gpuTime?: number;
    uploadTime?: number;
  };
  release(): Promise<void>;
};

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function createWorkerRendererPipeline(
  options: WorkerRendererPipelineOptions
): Promise<WorkerRendererPipeline> {
  const [nativeWidth, nativeHeight] = options.nativeSize;
  const [outputWidth, outputHeight] = options.outputSize;

  options.canvas.width = outputWidth;
  options.canvas.height = outputHeight;

  const renderer = await createGpuRenderer({
    canvas: options.canvas,
    nativeWidth,
    nativeHeight,
    preferredBackend: options.backend,
    capabilities: detectWorkerGpuCapabilities(options.canvas, options.backend),
    allowCanvas2D: false,
    preset: options.preset
  }) as RenderPipeline;

  if (!isWorkerRenderBackend(renderer.backend)) {
    throw new Error(`Worker renderer resolved unsupported backend '${renderer.backend}'`);
  }

  return {
    backend: renderer.backend,
    render: (source: TexImageSource): void => {
      renderer.renderFrame(source);
    },
    resize: (width: number, height: number): void => {
      renderer.resize(width, height);
    },
    captureFrame: async (): Promise<ImageBitmap> => {
      return renderer.captureFrame();
    },
    getStats: (): RenderStats => {
      return renderer.getStats();
    },
    dispose: async (): Promise<void> => {
      await renderer.dispose();
    },
    setPreset: (preset: RenderPreset): void => {
      renderer.setPreset(preset);
    },
    setBrightness: (value: number): void => {
      renderer.setBrightness(value);
    }
  };
}

export function startWorkerRendererService(workerScope: WorkerRendererServiceScope): void {
  let renderer: WorkerRenderer | null = null;
  let canvas: OffscreenCanvas | null = null;
  let isInitialized = false;
  let isDestroyed = false;
  /**
   * Set synchronously the moment a DESTROY message is dispatched, before any
   * await. An in-flight RELEASE whose continuations run before the DESTROY
   * handler body uses this to suppress its own RELEASED acknowledgement.
   */
  let destroyRequested = false;
  /**
   * Monotonic render-session generation. Every INIT, RELEASE and DESTROY opens a
   * new generation. Messages captured under an older generation must never touch
   * renderer state or post responses after they resume from an await.
   */
  let generation = 0;
  let frameCount = 0;
  let totalFrameTime = 0;
  let lastStatsTime = performance.now();
  let captureRequested = false;
  let captureFrame: ImageBitmap | null = null;
  let activePreset: RenderPreset | null = null;

  function isCurrent(sessionGeneration: number): boolean {
    return !isDestroyed && sessionGeneration === generation;
  }

  /**
   * Generation match without the destroyed gate. The DESTROY handler itself
   * runs after `isDestroyed` has been raised, so it cannot use isCurrent:
   * only the lifecycle owner that still holds the latest generation may emit
   * the terminal DESTROYED response.
   */
  function isGenerationCurrent(sessionGeneration: number): boolean {
    return sessionGeneration === generation;
  }

  function postWorkerError(payload: WorkerErrorPayload): void {
    workerScope.postMessage(createWorkerResponse(WorkerResponseType.ERROR, payload));
  }

  async function createRenderer(
    canvasToUse: OffscreenCanvas,
    config: WorkerRendererConfig,
    preset: RenderPreset
  ): Promise<WorkerRenderer> {
    const pipeline = await createWorkerRendererPipeline({
      canvas: canvasToUse,
      backend: config.backend,
      nativeSize: [config.nativeWidth, config.nativeHeight],
      outputSize: [config.targetWidth, config.targetHeight],
      preset
    });

    const workerRenderer: WorkerRenderer = {
      config,
      pipeline,
      render: (imageBitmap) => {
        workerRenderer.pipeline.render(imageBitmap);
      },
      setPreset: (nextPreset) => {
        activePreset = nextPreset;
        workerRenderer.pipeline.setPreset(nextPreset);
      },
      resize: (width, height, scaleFactor) => {
        workerRenderer.config.scaleFactor = scaleFactor;
        workerRenderer.pipeline.resize(width, height);
      },
      captureFrame: () => workerRenderer.pipeline.captureFrame(),
      getStats: () => workerRenderer.pipeline.getStats(),
      release: async () => {
        await workerRenderer.pipeline.dispose();
      }
    };

    return workerRenderer;
  }

  /**
   * Tears down a renderer that was created but could not become the active one
   * (failed/superseded INIT). Disposal errors must not mask the original
   * initialization failure.
   */
  async function discardRenderer(staleRenderer: WorkerRenderer): Promise<void> {
    try {
      await staleRenderer.release();
    } catch {
      // Best-effort cleanup; the caller owns the primary error reporting.
    }
  }

  /**
   * Coordinates disposal of the active renderer. Lifecycle commands can
   * interleave while a disposal is still in flight (RELEASE followed by
   * DESTROY, or a re-INIT), so every waiter must observe the same disposal
   * promise instead of starting a second, racing one.
   */
  let activeDisposal: Promise<void> | null = null;

  function beginDisposal(staleRenderer: WorkerRenderer | null): Promise<void> {
    // A lifecycle command interposed while an earlier disposal is still in
    // flight joins the same promise instead of starting a competing one.
    if (activeDisposal) {
      return activeDisposal;
    }
    if (!staleRenderer) {
      return Promise.resolve();
    }
    activeDisposal = staleRenderer.release().finally(() => {
      activeDisposal = null;
    });
    return activeDisposal;
  }

  async function handleInit(payload: InitPayload): Promise<void> {
    // A new render session starts: everything still in flight belongs to a
    // dead generation and must be ignored once it resumes.
    const sessionGeneration = ++generation;
    const previousRenderer = renderer;

    renderer = null;
    isInitialized = false;
    activePreset = null;
    clearCaptureState();

    try {
      const { canvas: offscreenCanvas, config } = payload;
      const canvasToUse = offscreenCanvas || canvas;
      if (!canvasToUse) {
        throw new Error('No canvas available for initialization');
      }
      if (offscreenCanvas) {
        canvas = offscreenCanvas;
      }

      if (previousRenderer) {
        await beginDisposal(previousRenderer);
      }
      if (!isCurrent(sessionGeneration)) {
        return;
      }

      const preset = resolvePreset(config.presetId);
      const nextRenderer = await createRenderer(canvasToUse, config, preset);

      if (!isCurrent(sessionGeneration)) {
        // A third lifecycle command won the race while the renderer was being
        // built: it never becomes active, so dispose it without touching state.
        await discardRenderer(nextRenderer);
        return;
      }

      activePreset = preset;
      renderer = nextRenderer;
      isInitialized = true;
      captureRequested = false;
      frameCount = 0;
      totalFrameTime = 0;
      lastStatsTime = performance.now();

      workerScope.postMessage(createWorkerResponse(WorkerResponseType.READY, {
        backend: nextRenderer.pipeline.backend
      }));
    } catch (error) {
      if (!isCurrent(sessionGeneration)) {
        return;
      }
      // A failed INIT never leaves a half-built renderer behind: the session
      // stays uninitialized and only reports INIT_FAILED.
      renderer = null;
      isInitialized = false;
      postWorkerError({
        message: getErrorMessage(error),
        stack: error instanceof Error ? error.stack : undefined,
        code: 'INIT_FAILED'
      });
    }
  }

  function clearCaptureState(): void {
    captureRequested = false;
    if (captureFrame) {
      captureFrame.close();
      captureFrame = null;
    }
  }

  async function handleFrame(payload: FramePayload, sessionGeneration: number): Promise<void> {
    const { imageBitmap } = payload;
    if (!isCurrent(sessionGeneration) || !isInitialized || !renderer) {
      // Dropped frames still own their bitmap until it is closed or transferred.
      imageBitmap?.close();
      return;
    }

    const activeRenderer = renderer;
    const frameStart = performance.now();
    try {
      activeRenderer.render(imageBitmap);

      if (captureRequested) {
        const captured = await activeRenderer.captureFrame();
        if (!isCurrent(sessionGeneration)) {
          captured.close();
          return;
        }
        captureFrame = captured;
        captureRequested = false;
      }

      if (!isCurrent(sessionGeneration)) {
        return;
      }

      const frameTime = performance.now() - frameStart;
      frameCount++;
      totalFrameTime += frameTime;
      maybePostStats(sessionGeneration);

      if (!isCurrent(sessionGeneration)) {
        return;
      }

      workerScope.postMessage(createWorkerResponse(WorkerResponseType.FRAME_RENDERED));
    } catch (error) {
      if (!isCurrent(sessionGeneration)) {
        return;
      }
      postWorkerError({
        message: getErrorMessage(error),
        code: 'RENDER_FAILED'
      });
    } finally {
      imageBitmap?.close();
    }
  }

  function maybePostStats(sessionGeneration: number): void {
    if (!isCurrent(sessionGeneration) || !renderer) {
      return;
    }

    const now = performance.now();
    if (now - lastStatsTime < 1000) {
      return;
    }

    const stats = renderer.getStats();
    const averageFrameTime = frameCount > 0
      ? totalFrameTime / frameCount
      : stats.frameTime;
    workerScope.postMessage(createWorkerResponse(WorkerResponseType.STATS, {
      fps: frameCount,
      frameTime: Number(averageFrameTime.toFixed(2)),
      gpuTime: stats.gpuTime,
      uploadTime: stats.uploadTime
    }));
    frameCount = 0;
    totalFrameTime = 0;
    lastStatsTime = now;
  }

  function handleResize(payload: ResizePayload, sessionGeneration: number): void {
    if (!isCurrent(sessionGeneration) || !isInitialized || !renderer) return;
    try {
      const { width, height, scaleFactor } = payload;
      renderer.resize(width, height, scaleFactor);

      if (canvas) {
        canvas.width = width;
        canvas.height = height;
      }
    } catch (error) {
      if (!isCurrent(sessionGeneration)) {
        return;
      }
      postWorkerError({
        message: getErrorMessage(error),
        code: 'RESIZE_FAILED'
      });
    }
  }

  function handleSetPreset(payload: PresetPayload, sessionGeneration: number): void {
    if (!isCurrent(sessionGeneration) || !isInitialized || !renderer) return;

    try {
      renderer.setPreset(payload.preset);
      if (!activePreset) {
        activePreset = payload.preset;
      }
    } catch (error) {
      if (!isCurrent(sessionGeneration)) {
        return;
      }
      postWorkerError({
        message: getErrorMessage(error),
        code: 'PRESET_UPDATE_FAILED'
      });
    }
  }

  function handleSetBrightness(payload: { brightness: number }, sessionGeneration: number): void {
    if (!isCurrent(sessionGeneration) || !isInitialized || !renderer) return;

    try {
      renderer.pipeline.setBrightness(payload.brightness);
    } catch (error) {
      if (!isCurrent(sessionGeneration)) {
        return;
      }
      postWorkerError({
        message: getErrorMessage(error),
        code: 'BRIGHTNESS_UPDATE_FAILED'
      });
    }
  }

  function handleRequestCapture(sessionGeneration: number): void {
    if (!isCurrent(sessionGeneration) || !isInitialized || !renderer) {
      if (isCurrent(sessionGeneration)) {
        postWorkerError({
          message: 'Capture renderer not initialized',
          code: 'NO_RENDERER'
        });
      }
      return;
    }

    captureRequested = true;
    workerScope.postMessage(createWorkerResponse(WorkerResponseType.CAPTURE_REQUESTED));
  }

  async function handleCapture(sessionGeneration: number): Promise<void> {
    if (!isCurrent(sessionGeneration) || !isInitialized || !renderer) {
      if (isCurrent(sessionGeneration)) {
        postWorkerError({
          message: 'Capture renderer not initialized',
          code: 'NO_RENDERER'
        });
      }
      return;
    }

    if (!canvas) {
      postWorkerError({
        message: 'Canvas not initialized',
        code: 'NO_CANVAS'
      });
      return;
    }

    const activeRenderer = renderer;
    try {
      const queuedFrame = captureFrame;
      const frameToSend = queuedFrame ?? await activeRenderer.captureFrame();
      if (!isCurrent(sessionGeneration)) {
        // A capture produced for a dead session is owned by nobody: close it.
        frameToSend.close();
        return;
      }

      if (queuedFrame) {
        // Ownership transfers to the main thread via postMessage; the worker
        // must not close this bitmap itself.
        captureFrame = null;
      }

      workerScope.postMessage(
        createWorkerResponse(WorkerResponseType.CAPTURE_READY, {
          bitmap: frameToSend
        }),
        [frameToSend]
      );
    } catch (error) {
      if (!isCurrent(sessionGeneration)) {
        return;
      }
      postWorkerError({
        message: `Failed to capture frame: ${getErrorMessage(error)}`,
        code: 'CAPTURE_FAILED'
      });
    }
  }

  async function handleRelease(sessionGeneration: number): Promise<void> {
    // RELEASE opens a new generation so frames already in flight become stale.
    const activeRenderer = renderer;
    clearCaptureState();
    frameCount = 0;
    totalFrameTime = 0;
    lastStatsTime = performance.now();
    renderer = null;
    isInitialized = false;

    if (activeRenderer || activeDisposal) {
      try {
        await beginDisposal(activeRenderer);
      } catch (error) {
        if (isCurrent(sessionGeneration)) {
          postWorkerError({
            message: getErrorMessage(error),
            code: 'RELEASE_FAILED'
          });
        }
      }
    }

    // A DESTROY that raced with this release owns the terminal state and
    // response; never acknowledge a release once destruction was requested,
    // even if this handler's continuations run before the DESTROY handler body.
    if (destroyRequested) {
      return;
    }

    // A newer INIT/RELEASE that raced with this release owns the response;
    // the release acknowledgement only belongs to a worker still on this
    // generation.
    if (sessionGeneration === generation) {
      workerScope.postMessage(createWorkerResponse(WorkerResponseType.RELEASED));
    }
  }

  async function handleDestroy(sessionGeneration: number): Promise<void> {
    const activeRenderer = renderer;
    clearCaptureState();
    renderer = null;
    isInitialized = false;
    canvas = null;
    frameCount = 0;
    totalFrameTime = 0;

    if (activeRenderer || activeDisposal) {
      try {
        // Joins an in-flight RELEASE/INIT disposal instead of starting a
        // competing one, so DESTROYED is always posted after disposal settles.
        await beginDisposal(activeRenderer);
      } catch (error) {
        if (isGenerationCurrent(sessionGeneration)) {
          postWorkerError({
            message: getErrorMessage(error),
            code: 'DESTROY_FAILED'
          });
        }
      }
    }

    if (isGenerationCurrent(sessionGeneration)) {
      workerScope.postMessage(createWorkerResponse(WorkerResponseType.DESTROYED));
      workerScope.close();
    }
  }

  workerScope.onmessage = async (event) => {
    // After DESTROY the worker accepts no further render instructions. Any
    // bitmap delivered with a late message is released instead of leaked.
    if (isDestroyed) {
      const lateMessage = event.data;
      if (
        isValidWorkerMessage(lateMessage) &&
        lateMessage.type === WorkerMessageType.FRAME &&
        lateMessage.payload
      ) {
        lateMessage.payload.imageBitmap?.close();
      }
      return;
    }

    const message = event.data;
    if (!isValidWorkerMessage(message)) {
      postWorkerError({
        message: 'Invalid message format',
        code: 'INVALID_MESSAGE'
      });
      return;
    }

    const { type, payload } = message;
    // Every command is tagged with the generation observed at dispatch time.
    // Lifecycle commands advance the generation themselves; render commands
    // compare against it after every await.
    const sessionGeneration = generation;
    switch (type) {
      case WorkerMessageType.INIT:
        await handleInit(payload);
        break;
      case WorkerMessageType.FRAME:
        await handleFrame(payload, sessionGeneration);
        break;
      case WorkerMessageType.RESIZE:
        handleResize(payload, sessionGeneration);
        break;
      case WorkerMessageType.SET_PRESET:
        handleSetPreset(payload, sessionGeneration);
        break;
      case WorkerMessageType.SET_BRIGHTNESS:
        handleSetBrightness(payload, sessionGeneration);
        break;
      case WorkerMessageType.REQUEST_CAPTURE:
        handleRequestCapture(sessionGeneration);
        break;
      case WorkerMessageType.CAPTURE:
        await handleCapture(sessionGeneration);
        break;
      case WorkerMessageType.RELEASE:
        await handleRelease(++generation);
        break;
      case WorkerMessageType.DESTROY:
        // Marked synchronously (before the first await) so an in-flight
        // RELEASE resuming ahead of this handler suppresses its own response.
        destroyRequested = true;
        isDestroyed = true;
        await handleDestroy(++generation);
        break;
    }
  };
}
