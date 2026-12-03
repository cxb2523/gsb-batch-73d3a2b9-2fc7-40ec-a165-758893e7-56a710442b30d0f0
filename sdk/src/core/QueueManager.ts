/**
 * Queue Manager - Offline queue with localStorage persistence
 *
 * The queue is the durable boundary between the BatchManager and the
 * transport. Events are stored exactly as attributed at ingestion time;
 * recovery from localStorage only deserializes them - it never re-stamps
 * session_id / view_id with the live session.
 */

import { BaseEvent } from '../types';
import { Logger } from '../utils/logger';

export interface QueuedBatch {
  id: string;
  events: BaseEvent[];
  timestamp: number;
  attempts: number;
}

const DEFAULT_STORAGE_KEY = 'openqoe_queue';

export class QueueManager {
  private queue: QueuedBatch[] = [];
  private maxQueueSize: number;
  private persistToStorage: boolean;
  private storageKey: string;
  private logger: Logger;

  constructor(
    maxQueueSize: number = 100,
    persistToStorage: boolean = true,
    logger?: Logger,
    storageKey: string = DEFAULT_STORAGE_KEY,
  ) {
    this.maxQueueSize = maxQueueSize;
    this.persistToStorage = persistToStorage;
    this.storageKey = storageKey || DEFAULT_STORAGE_KEY;
    this.logger = logger ?? new Logger(false, 'error');

    // Load persisted queue
    if (this.persistToStorage) {
      this.loadFromStorage();
    }
  }

  /**
   * Enqueue a batch of events.
   *
   * The FIFO cap counts queued batches (the existing rule): when the queue
   * exceeds maxQueueSize the oldest batches are evicted first.
   */
  enqueue(events: BaseEvent[]): string {
    const batch: QueuedBatch = {
      id: this.generateId(),
      events,
      timestamp: Date.now(),
      attempts: 0
    };

    this.queue.push(batch);
    this.logger.debug(`Batch enqueued: ${batch.id}, queue size: ${this.queue.length}`);

    // Enforce max queue size (FIFO eviction)
    this.evictOverflow();

    // Persist to storage
    if (this.persistToStorage) {
      this.saveToStorage();
    }

    return batch.id;
  }

  /**
   * Remove oldest batches until the queue is within the FIFO cap.
   */
  private evictOverflow(): void {
    while (this.queue.length > this.maxQueueSize) {
      const removed = this.queue.shift();
      this.logger.warn(`Queue full, removing oldest batch: ${removed?.id}`);
    }
  }

  /**
   * Dequeue next batch (removes the head and persists).
   */
  dequeue(): QueuedBatch | null {
    if (this.queue.length === 0) {
      return null;
    }

    const batch = this.queue.shift() || null;

    if (batch) {
      this.logger.debug(`Batch dequeued: ${batch.id}`);

      if (this.persistToStorage) {
        this.saveToStorage();
      }
    }

    return batch;
  }

  /**
   * Peek at next batch without removing it
   */
  peek(): QueuedBatch | null {
    return this.queue[0] || null;
  }

  /**
   * Return the current queue contents (defensive copy of the batch list).
   */
  getBatches(): QueuedBatch[] {
    return [...this.queue];
  }

  /**
   * Re-queue a batch (for retry). The batch is placed at the front so it is
   * the next one attempted; its attempt counter is incremented.
   */
  requeue(batch: QueuedBatch): void {
    batch.attempts += 1;
    this.queue.unshift(batch); // Add to front of queue

    this.logger.debug(`Batch requeued: ${batch.id}, attempt: ${batch.attempts}`);

    this.evictOverflow();

    if (this.persistToStorage) {
      this.saveToStorage();
    }
  }

  /**
   * Persist current queue state (used after mutating a head batch's attempts).
   */
  persist(): void {
    if (this.persistToStorage) {
      this.saveToStorage();
    }
  }

  /**
   * Remove a specific batch by ID
   */
  remove(batchId: string): void {
    const index = this.queue.findIndex(b => b.id === batchId);
    if (index !== -1) {
      this.queue.splice(index, 1);
      this.logger.debug(`Batch removed: ${batchId}`);

      if (this.persistToStorage) {
        this.saveToStorage();
      }
    }
  }

  /**
   * Get queue size (number of batches)
   */
  getSize(): number {
    return this.queue.length;
  }

  /**
   * Get total event count in queue
   */
  getEventCount(): number {
    return this.queue.reduce((sum, batch) => sum + batch.events.length, 0);
  }

  /**
   * Clear entire queue
   */
  clear(): void {
    this.queue = [];
    this.logger.info('Queue cleared');

    if (this.persistToStorage) {
      this.saveToStorage();
    }
  }

  /**
   * Save queue to localStorage
   */
  private saveToStorage(): void {
    if (typeof localStorage === 'undefined') return;

    try {
      const data = JSON.stringify(this.queue);
      localStorage.setItem(this.storageKey, data);
    } catch (error) {
      this.logger.warn('Failed to save queue to storage:', error);
    }
  }

  /**
   * Load queue from localStorage.
   *
   * Recovered batches are used verbatim: their events keep the session_id /
   * view_id that were pinned at ingestion. We only validate shape and apply
   * the FIFO cap so a shrunk maxQueueSize cannot be exceeded after recovery.
   */
  private loadFromStorage(): void {
    if (typeof localStorage === 'undefined') return;

    try {
      const data = localStorage.getItem(this.storageKey);
      if (!data) {
        return;
      }

      const parsed: unknown = JSON.parse(data);
      if (!Array.isArray(parsed)) {
        this.logger.warn('Persisted queue is not an array; ignoring');
        this.queue = [];
        return;
      }

      this.queue = parsed
        .filter((entry): entry is Record<string, unknown> =>
          typeof entry === 'object' && entry !== null,
        )
        .map((entry, index) => {
          const events = Array.isArray(entry.events)
            ? (entry.events as BaseEvent[])
            : [];
          return {
            id: typeof entry.id === 'string' && entry.id ? entry.id : `restored_${index}_${this.generateId()}`,
            events,
            timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : Date.now(),
            attempts: typeof entry.attempts === 'number' ? entry.attempts : 0,
          } satisfies QueuedBatch;
        });

      // Apply the same FIFO cap to recovered history.
      this.evictOverflow();

      this.logger.info(`Loaded ${this.queue.length} batches from storage`);
    } catch (error) {
      this.logger.warn('Failed to load queue from storage:', error);
      this.queue = [];
    }
  }

  /**
   * Generate unique batch ID
   */
  private generateId(): string {
    return `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  }
}
