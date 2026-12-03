/**
 * Batch Manager - Accumulates events and triggers flushes
 *
 * Attribution invariant: every event is stamped with the active
 * session_id / view_id at *ingestion* time (see {@link pinAttribution}).
 * Once an event sits in a batch it is immutable with respect to session
 * switches: rotating the session/view, switching players or ending the
 * session never rewrites identifiers of already batched events.
 *
 * Lifecycle invariant: a batch is handed to a flush callback exactly once
 * (the batch array is detached synchronously before delivery). {@link flush},
 * {@link flushSync}, {@link destroy} and {@link close} coordinate through
 * tracked in-flight deliveries so repeated close-out calls never produce
 * duplicate batches.
 */

import { BaseEvent } from "../types";
import { Logger } from "../utils/logger";

/**
 * Minimal attribution source implemented by SessionManager.
 */
export interface EventAttributionProvider {
  getSessionId(): string | null;
  getViewId(): string | null;
}

/**
 * Optional BatchManager wiring.
 */
export interface BatchManagerOptions {
  /** Provides the session/view identity to pin onto ingested events. */
  attribution?: EventAttributionProvider | null;
  /**
   * Invoked when an async flush callback rejects. The SDK wires this to
   * QueueManager.enqueue so failed batches land in the durable offline queue
   * instead of being silently dropped.
   */
  onFlushError?: (events: BaseEvent[], error: unknown) => void;
}

export type AsyncFlushCallback = (events: BaseEvent[]) => Promise<void>;
export type SyncFlushCallback = (events: BaseEvent[]) => void;

function isLoggerLike(value: unknown): value is Logger {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Logger).debug === "function" &&
    typeof (value as Logger).error === "function"
  );
}

export class BatchManager {
  private batch: BaseEvent[] = [];
  private maxBatchSize: number;
  private maxBatchInterval: number;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly FlushCallback: AsyncFlushCallback;
  private readonly syncFlushCallback: SyncFlushCallback | null;
  private readonly logger: Logger;
  private readonly attribution: EventAttributionProvider | null;
  private readonly onFlushError: NonNullable<BatchManagerOptions["onFlushError"]> | null;

  /** True once destroy()/close() has run; the manager rejects new events. */
  private destroyed = false;
  /** Promise of the terminal close-out, shared by repeated close() calls. */
  private closePromise: Promise<void> | null = null;
  /** Deliveries currently in flight (used by close() to wait for收口). */
  private readonly activeJobs = new Set<Promise<void>>();

  private readonly unloadHandler = (): void => {
    this.flushSync();
  };

  /**
   * Supported call shapes:
   *
   * - Legacy/test form: `new BatchManager(size, interval, asyncCb, logger)`
   * - Full form: `new BatchManager(size, interval, asyncCb, syncCb, logger, options?)`
   *
   * The optional tail argument may be a {@link BatchManagerOptions} bag, a
   * QueueManager-like object (exposes `enqueue`), or an
   * {@link EventAttributionProvider}-like object (exposes
   * `getSessionId`/`getViewId`); these are wired automatically.
   */
  constructor(
    maxBatchSize: number = 10,
    maxBatchInterval: number = 5000,
    asyncFlushCallback?: AsyncFlushCallback,
    flushSyncCallbackOrLogger?: SyncFlushCallback | Logger,
    loggerOrOptions?: Logger | BatchManagerOptions | object,
    options?: BatchManagerOptions | object,
  ) {
    this.maxBatchSize = maxBatchSize;
    this.maxBatchInterval = maxBatchInterval;

    if (typeof asyncFlushCallback !== "function") {
      throw new Error("BatchManager: an async flush callback is required");
    }
    this.FlushCallback = asyncFlushCallback;

    // Normalize the overloaded tail arguments.
    let syncCallback: SyncFlushCallback | null = null;
    let logger: Logger | null = null;
    const resolvedOptions: BatchManagerOptions = {};

    if (typeof flushSyncCallbackOrLogger === "function") {
      syncCallback = flushSyncCallbackOrLogger as SyncFlushCallback;
    } else if (isLoggerLike(flushSyncCallbackOrLogger)) {
      logger = flushSyncCallbackOrLogger;
    }

    const applyWiring = (raw: object): void => {
      const candidate = raw as Partial<BatchManagerOptions> & {
        enqueue?: (events: BaseEvent[]) => unknown;
        getSessionId?: () => string | null;
        getViewId?: () => string | null;
      };

      if (typeof candidate.attribution === "object" && candidate.attribution) {
        resolvedOptions.attribution =
          candidate.attribution as EventAttributionProvider;
      } else if (
        !resolvedOptions.attribution &&
        (typeof candidate.getSessionId === "function" ||
          typeof candidate.getViewId === "function")
      ) {
        resolvedOptions.attribution = candidate as EventAttributionProvider;
      }

      if (typeof candidate.onFlushError === "function") {
        resolvedOptions.onFlushError = candidate.onFlushError;
      } else if (
        !resolvedOptions.onFlushError &&
        typeof candidate.enqueue === "function"
      ) {
        const enqueue = candidate.enqueue.bind(candidate);
        resolvedOptions.onFlushError = (events) => {
          enqueue(events);
        };
      }
    };

    if (isLoggerLike(loggerOrOptions)) {
      logger = loggerOrOptions;
    } else if (loggerOrOptions && typeof loggerOrOptions === "object") {
      applyWiring(loggerOrOptions);
    }

    if (options && typeof options === "object") {
      applyWiring(options);
    }

    this.syncFlushCallback = syncCallback;
    this.logger = logger ?? new Logger(false, "error");
    this.attribution = resolvedOptions.attribution ?? null;
    this.onFlushError = resolvedOptions.onFlushError ?? null;

    // Set up to flush on page unload
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("beforeunload", this.unloadHandler);
    }
  }

  /**
   * Pin the current session/view identity onto an event at ingestion time.
   *
   * The attribution provider is read exactly once here; afterwards the event
   * object is never re-stamped by BatchManager, Transport or QueueManager.
   * If no session is active (e.g. after endSession), the identities already
   * baked into the event by EventCollector are preserved.
   */
  private pinAttribution(event: BaseEvent): void {
    if (this.attribution) {
      const sessionId = this.attribution.getSessionId();
      const viewId = this.attribution.getViewId();
      if (sessionId) {
        event.session_id = sessionId;
      } else if (!event.session_id) {
        event.session_id = "unknown";
      }
      if (viewId) {
        event.view_id = viewId;
      } else if (!event.view_id) {
        event.view_id = "unknown";
      }
    } else {
      if (!event.session_id) event.session_id = "unknown";
      if (!event.view_id) event.view_id = "unknown";
    }
  }

  /**
   * Add event to batch. Attribution is pinned at this moment.
   */
  addEvent(event: BaseEvent): void {
    if (this.destroyed) {
      this.logger.warn(
        `BatchManager destroyed; dropping event before batching: ${event.event_type}`,
      );
      return;
    }

    this.pinAttribution(event);
    this.batch.push(event);
    this.logger.debug(`Event added to batch: ${event.event_type}`, event);

    // Check if batch size reached
    if (this.batch.length >= this.maxBatchSize) {
      void this.flush();
      return;
    }

    // Start timer if not already running
    if (!this.flushTimer) {
      this.startTimer();
    }
  }

  addBeaconEventAndSend(event: BaseEvent): void {
    if (this.destroyed) {
      this.logger.warn(
        `BatchManager destroyed; dropping beacon event: ${event.event_type}`,
      );
      return;
    }

    this.pinAttribution(event);
    this.batch.push(event);
    this.logger.debug(
      `Beacon Event added to batch: ${event.event_type}`,
      event,
    );
    this.flushSync();
  }

  /**
   * Detach the current batch synchronously. The batch array is replaced so
   * that a concurrent flush/flushSync/destroy can never deliver the same
   * events twice.
   */
  private takeBatch(): BaseEvent[] {
    const eventsToSend = [...this.batch];
    this.batch = [];
    return eventsToSend;
  }

  /**
   * Deliver a detached batch through the async flush callback. Errors are
   * routed to the failure hook (offline queue) instead of being swallowed.
   * The returned promise never rejects so fire-and-forget callers are safe.
   */
  private deliver(eventsToSend: BaseEvent[]): Promise<void> {
    const job = (async (): Promise<void> => {
      this.logger.debug(`Flushing batch of ${eventsToSend.length} events`);
      try {
        await this.FlushCallback(eventsToSend);
        this.logger.debug("Batch flushed successfully");
      } catch (error) {
        this.logger.error("Failed to flush batch:", error);
        if (this.onFlushError) {
          try {
            this.onFlushError(eventsToSend, error);
          } catch (hookError) {
            this.logger.error("Batch flush failure hook threw:", hookError);
          }
        }
      }
    })();

    this.activeJobs.add(job);
    job.finally(() => {
      this.activeJobs.delete(job);
    });
    return job;
  }

  /**
   * Flush batch (async).
   *
   * The batch is detached and the flush callback is invoked synchronously
   * within this call (so callers that do not await still observe the
   * handoff immediately). Concurrent calls each detach their own disjoint
   * batch; callers awaiting the returned promise wait for delivery (and for
   * any batches buffered while a previous delivery was in flight).
   */
  async flush(): Promise<void> {
    this.stopTimer();

    if (this.batch.length === 0) {
      return;
    }

    const eventsToSend = this.takeBatch();
    const job = this.deliver(eventsToSend);

    try {
      await job;
    } catch {
      // deliver() already contains all error handling; this is defensive.
    }

    // Events may have been added while the delivery was in flight (the timer
    // was stopped but addEvent can start a new one). Drain them too so a
    // close-out flushes everything once.
    if (this.batch.length > 0 && !this.destroyed) {
      await this.flush();
    }
  }

  /**
   * Flush batch synchronously (for page unload / beacon path).
   *
   * The callback is invoked synchronously when a sync callback (sendBeacon /
   * sync XHR) is available; otherwise the async pipeline is kicked off and
   * its callback is still invoked synchronously up to the first await.
   */
  flushSync(): void {
    this.stopTimer();

    if (this.batch.length === 0) {
      return;
    }

    const eventsToSend = this.takeBatch();

    this.logger.debug(
      `Flushing batch synchronously: ${eventsToSend.length} events`,
    );

    const hasBeacon =
      typeof navigator !== "undefined" &&
      typeof (navigator as Navigator & { sendBeacon?: unknown }).sendBeacon ===
        "function";

    try {
      if (hasBeacon && this.syncFlushCallback) {
        this.syncFlushCallback(eventsToSend);
      } else {
        // No synchronous transport configured/available: use the async
        // callback. Its invocation (and therefore the queue handoff) happens
        // synchronously; delivery settles in the background.
        void this.deliver(eventsToSend);
      }
    } catch (error) {
      this.logger.error("Synchronous flush failed:", error);
      if (this.onFlushError) {
        try {
          this.onFlushError(eventsToSend, error);
        } catch (hookError) {
          this.logger.error("Batch flush failure hook threw:", hookError);
        }
      }
    }
  }

  /**
   * Get current batch size
   */
  getBatchSize(): number {
    return this.batch.length;
  }

  /**
   * Clear batch (discards buffered events without sending).
   */
  clear(): void {
    this.stopTimer();
    this.batch = [];
  }

  /**
   * Synchronous destroy (legacy lifecycle / unload-style teardown).
   *
   * Idempotent: repeated calls are no-ops and never deliver a second batch.
   * Performs a best-effort synchronous flush of buffered events.
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.stopTimer();
    this.removeUnloadListener();
    this.flushSync();
  }

  /**
   * Reliable terminal close-out used by the SDK lifecycle (endSession /
   * destroy). Drains the buffered batch through the async (queue-backed)
   * pipeline and waits for every in-flight delivery. Idempotent: all calls
   * share the same close promise, so repeated close-out never duplicates a
   * batch.
   */
  close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }

    this.destroyed = true;
    this.stopTimer();
    this.removeUnloadListener();

    this.closePromise = (async (): Promise<void> => {
      if (this.batch.length > 0) {
        await this.flush();
      }
      await Promise.allSettled(Array.from(this.activeJobs));
    })();

    return this.closePromise;
  }

  /**
   * Whether the manager has been terminated.
   */
  isDestroyed(): boolean {
    return this.destroyed;
  }

  private removeUnloadListener(): void {
    if (
      typeof window !== "undefined" &&
      typeof window.removeEventListener === "function"
    ) {
      window.removeEventListener("beforeunload", this.unloadHandler);
    }
  }

  /**
   * Start flush timer
   */
  private startTimer(): void {
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, this.maxBatchInterval);
  }

  /**
   * Stop flush timer
   */
  private stopTimer(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}
