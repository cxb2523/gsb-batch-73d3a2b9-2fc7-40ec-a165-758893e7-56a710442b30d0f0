/**
 * Transport - HTTP client for sending events
 *
 * The Transport is the single choke point between the BatchManager and the
 * offline QueueManager:
 *
 *   BatchManager --flush--> Transport.send --enqueue--> QueueManager
 *                              |
 *                              +-- pump (serialized) --> HTTP fetch
 *
 * The pump is serialized by a coalescing mutex (concurrent flush / online /
 * init requests share one drain loop, with at most one follow-up pass), so
 * the same head batch is never sent by two overlapping pumps. A failed
 * batch stays at the queue head (with its pinned session identities
 * untouched) and is retried on the next pump (online event, explicit flush
 * or scheduled backoff).
 */

import { BaseEvent } from "../types";
import { Logger } from "../utils/logger";
import { RetryManager } from "./RetryManager";
import { QueueManager, QueuedBatch } from "./QueueManager";

export class Transport {
  private endpointUrl: string;
  private retryManager: RetryManager;
  private queueManager: QueueManager;
  private logger: Logger;

  /** Serializes queue drains so at most one pump loop runs at a time. */
  private pumping = false;
  /** A pump request arrived while a drain was running; re-pass afterwards. */
  private pumpQueued = false;
  /** Promise of the currently running pump (shared by concurrent callers). */
  private pumpPromise: Promise<void> = Promise.resolve();
  /** Timer for a scheduled backoff retry of the retained head batch. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  private readonly handleOnline = (): void => {
    this.logger.info("Network online, processing queue");
    this.clearRetryTimer();
    void this.processQueue();
  };

  constructor(
    endpointUrl: string,
    retryManager: RetryManager,
    queueManager: QueueManager,
    logger: Logger,
  ) {
    this.endpointUrl = endpointUrl;
    this.retryManager = retryManager;
    this.queueManager = queueManager;
    this.logger = logger;

    // Process queue on init (recovers batches persisted by a previous run).
    void this.processQueue();

    // Set up online/offline handlers
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", this.handleOnline);
    }
  }

  /**
   * Send batch of events.
   *
   * The batch is always handed to the durable offline queue first (FIFO cap
   * + localStorage persistence inside QueueManager), then the queue is
   * pumped immediately when online. This method resolves once the queue
   * drain for this handoff has settled; network failures never reject here
   * because the failed batch is retained by the queue.
   */
  async send(events: BaseEvent[]): Promise<void> {
    // Durable handoff: even if the network send below fails, the events are
    // safe in the QueueManager (memory + localStorage).
    this.queueManager.enqueue(events);

    if (this.isOnline()) {
      await this.processQueue();
    } else {
      this.logger.info("Offline, events queued for later");
      this.scheduleRetry();
    }
  }

  /**
   * Trigger a queue drain and wait for the pump to settle.
   *
   * Public so SDK lifecycle (flush/endSession/destroy) and tests can await
   * recovery deterministically. Concurrent calls coalesce onto the running
   * pump (with one follow-up pass if requested mid-drain), so the same head
   * batch is never sent by two overlapping pumps.
   */
  processQueue(): Promise<void> {
    if (this.destroyed) {
      return Promise.resolve();
    }
    this.clearRetryTimer();

    if (this.pumping) {
      // A drain is already in flight; make sure it performs another pass
      // once the current one finishes (e.g. a batch was just enqueued or the
      // network recovered).
      this.pumpQueued = true;
      return this.pumpPromise;
    }

    this.pumping = true;
    this.pumpPromise = this.runPump();
    return this.pumpPromise;
  }

  /**
   * Run drain passes until no further pump was requested. Each pass is a
   * FIFO drain ({@link drainQueue}); a pass stops at the first failure so
   * ordering and retry accounting stay deterministic.
   */
  private async runPump(): Promise<void> {
    try {
      do {
        this.pumpQueued = false;
        await this.drainQueue();
      } while (this.pumpQueued && !this.destroyed);
    } finally {
      this.pumping = false;
    }
  }

  /**
   * Drain queued batches FIFO. Each head batch gets a single HTTP attempt
   * per drain; on failure it is retained (or discarded after the retry
   * budget) and the drain stops so ordering is preserved.
   */
  private async drainQueue(): Promise<void> {
    while (this.queueManager.getSize() > 0 && this.isOnline() && !this.destroyed) {
      const batch = this.queueManager.peek();
      if (!batch) break;

      try {
        await this.sendBatch(batch.events);

        // Success - remove the head batch.
        this.queueManager.dequeue();
        this.logger.debug(`Batch ${batch.id} sent successfully`);
      } catch (error) {
        this.logger.error(`Failed to send batch ${batch.id}:`, error);
        this.handleBatchFailure(batch, error);
        // Stop processing further batches this drain; the failed head keeps
        // FIFO order and a later pump retries it.
        break;
      }
    }
  }

  /**
   * Account for a failed head batch: persist the attempt counter, decide
   * whether the retry budget is exhausted (discard) or the batch stays queued
   * and a backoff retry is scheduled.
   */
  private handleBatchFailure(batch: QueuedBatch, error: unknown): void {
    const previousAttempts = batch.attempts;
    batch.attempts = previousAttempts + 1;
    this.queueManager.persist();

    if (!this.retryManager.shouldRetry(previousAttempts, error)) {
      // Max retries reached or a permanent (4xx) error - discard the head.
      this.queueManager.dequeue();
      this.logger.warn(`Batch ${batch.id} discarded after max retries`);
      return;
    }

    // Keep the batch at the head (it was never dequeued). Schedule a
    // backoff retry; an explicit processQueue / online event cancels it.
    this.scheduleRetry(this.retryManager.calculateBackoff(previousAttempts));
  }

  private scheduleRetry(delay?: number): void {
    if (this.destroyed) return;
    this.clearRetryTimer();
    const wait =
      typeof delay === "number" && Number.isFinite(delay) && delay >= 0
        ? delay
        : 1000;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.processQueue();
    }, wait);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /**
   * Send a single batch via HTTP. No retry loop here: retry/backoff is owned
   * by the queue drain so failed batches are durably retained immediately.
   */
  private async sendBatch(events: BaseEvent[]): Promise<void> {
    const payload = {
      events,
    };

    this.logger.debug(`Sending ${events.length} events to ${this.endpointUrl}`);

    const response = await fetch(this.endpointUrl, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-SDK-Version": "1.0.0",
      },
      body: JSON.stringify(payload),
      keepalive: true, // Important for sendBeacon-like behavior
    });

    if (!response.ok) {
      const error: any = new Error(
        `HTTP ${response.status}: ${response.statusText}`,
      );
      error.status = response.status;
      error.response = response;

      // Try to get error details from response
      try {
        const errorData = await response.json();
        error.data = errorData;
      } catch (e) {
        // Ignore
      }

      throw error;
    }

    const result = await response.json();
    this.logger.debug("Batch sent successfully:", result);
  }

  /**
   * Send batch synchronously (for page unload).
   *
   * Uses sendBeacon / synchronous XHR when available. If the page is offline
   * or the synchronous send cannot be completed, the events are handed to the
   * durable offline queue (localStorage) instead of being lost.
   */
  sendSync(events: BaseEvent[]): void {
    const payload = {
      events,
    };

    if (!this.isOnline()) {
      this.logger.info("Offline, persisting sync-flushed events to queue");
      this.queueManager.enqueue(events);
      return;
    }

    // Use sendBeacon if available
    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      try {
        const blob = new Blob([JSON.stringify(payload)], {
          type: "application/json",
        });
        const sent = navigator.sendBeacon(this.endpointUrl, blob);
        if (sent) {
          this.logger.debug(`Sent ${events.length} events via sendBeacon`);
          return;
        }
        this.logger.warn("sendBeacon returned false, falling back to queue");
      } catch (error) {
        this.logger.error("sendBeacon failed:", error);
      }
      this.queueManager.enqueue(events);
      return;
    }

    // Fallback to synchronous XHR (not recommended but works)
    try {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", this.endpointUrl, false); // synchronous
      xhr.setRequestHeader("Content-Type", "application/json");
      xhr.send(JSON.stringify(payload));
      if (xhr.status >= 200 && xhr.status < 300) {
        this.logger.info(`Sent ${events.length} events via sync XHR`);
      } else {
        this.logger.warn(`Sync XHR returned HTTP ${xhr.status}, queueing`);
        this.queueManager.enqueue(events);
      }
    } catch (error) {
      this.logger.error("Sync XHR failed, queueing events:", error);
      this.queueManager.enqueue(events);
    }
  }

  /**
   * Tear down transport listeners and scheduled retries.
   */
  destroy(): void {
    this.destroyed = true;
    this.clearRetryTimer();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("online", this.handleOnline);
    }
  }

  /**
   * Check if online
   */
  private isOnline(): boolean {
    return typeof navigator === "undefined" || navigator.onLine !== false;
  }
}
