/**
 * QueueManager tests: FIFO cap, localStorage persistence and recovery.
 *
 * Covers acceptance A5 (FIFO eviction) and the durable-queue mechanics
 * underlying A2/A3.
 */

import { QueueManager } from '../../src/core/QueueManager';
import { Logger } from '../../src/utils/logger';
import { BaseEvent } from '../../src/types';

const logger = new Logger(false, 'error');

function makeEvent(marker: string, sessionId = 'sess-q', viewId = 'view-q'): BaseEvent {
  return {
    event_type: marker,
    event_time: 1_700_000_000_000,
    viewer_time: 1_700_000_000_000,
    org_id: 'org-q',
    player_id: 'player-q',
    session_id: sessionId,
    view_id: viewId,
    viewer_id: 'viewer-q',
  };
}

describe('QueueManager', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('FIFO size cap (A5)', () => {
    it('evicts the oldest batches when the batch cap is exceeded', () => {
      const queue = new QueueManager(3, false, logger);

      const ids: string[] = [];
      for (let i = 1; i <= 5; i++) {
        ids.push(queue.enqueue([makeEvent(`batch-${i}`)]));
      }

      expect(queue.getSize()).toBe(3);
      expect(queue.getEventCount()).toBe(3);

      const batches = queue.getBatches();
      // Oldest two batches (1 and 2) were evicted in FIFO order.
      expect(batches.map((b) => b.id)).toEqual(ids.slice(2));
      expect(batches[0].events[0].event_type).toBe('batch-3');
      expect(batches[2].events[0].event_type).toBe('batch-5');

      // The head is the next batch to send.
      expect(queue.peek()?.events[0].event_type).toBe('batch-3');
    });

    it('keeps the cap when batches contain multiple events', () => {
      const queue = new QueueManager(2, false, logger);
      queue.enqueue([makeEvent('a1'), makeEvent('a2')]);
      queue.enqueue([makeEvent('b1')]);
      queue.enqueue([makeEvent('c1'), makeEvent('c2'), makeEvent('c3')]);

      expect(queue.getSize()).toBe(2);
      expect(queue.getEventCount()).toBe(4); // b (1) + c (3); batch a evicted
      expect(queue.peek()?.events[0].event_type).toBe('b1');
    });
  });

  describe('localStorage persistence', () => {
    it('persists batches and restores them with identical session attribution', () => {
      const key = 'openqoe_queue_test_persist';
      const first = new QueueManager(100, true, logger, key);
      first.enqueue([
        makeEvent('old-session-event', 'session-old', 'view-old'),
      ]);

      const raw = localStorage.getItem(key);
      expect(raw).toBeTruthy();
      const stored = JSON.parse(raw as string);
      expect(stored).toHaveLength(1);
      expect(stored[0].events[0].session_id).toBe('session-old');
      expect(stored[0].events[0].view_id).toBe('view-old');

      // A fresh manager (simulating SDK restart / offline recovery) loads it.
      const restored = new QueueManager(100, true, logger, key);
      expect(restored.getSize()).toBe(1);
      const batch = restored.peek()!;
      expect(batch.events[0].session_id).toBe('session-old');
      expect(batch.events[0].view_id).toBe('view-old');
      expect(batch.events[0].event_type).toBe('old-session-event');
    });

    it('applies the FIFO cap to queue history recovered from storage', () => {
      const key = 'openqoe_queue_test_cap_recovery';
      const seeded = Array.from({ length: 6 }, (_, i) => ({
        id: `seed-${i}`,
        events: [makeEvent(`seed-event-${i}`)],
        timestamp: Date.now() - (6 - i) * 1000,
        attempts: 0,
      }));
      localStorage.setItem(key, JSON.stringify(seeded));

      const restored = new QueueManager(2, true, logger, key);
      expect(restored.getSize()).toBe(2);
      // The two newest batches survive; oldest are FIFO-evicted on load.
      expect(restored.getBatches().map((b) => b.id)).toEqual(['seed-4', 'seed-5']);
    });

    it('does not throw and starts empty on corrupted storage', () => {
      const key = 'openqoe_queue_test_corrupt';
      localStorage.setItem(key, '{not-json');

      const queue = new QueueManager(10, true, logger, key);
      expect(queue.getSize()).toBe(0);
    });

    it('supports isolated storage keys for concurrent instances', () => {
      const q1 = new QueueManager(10, true, logger, 'key-one');
      const q2 = new QueueManager(10, true, logger, 'key-two');
      q1.enqueue([makeEvent('only-in-one')]);

      expect(q1.getSize()).toBe(1);
      expect(q2.getSize()).toBe(0);
      expect(localStorage.getItem('key-one')).toContain('only-in-one');
      expect(localStorage.getItem('key-two')).toBeNull();
    });
  });

  describe('dequeue / requeue / remove', () => {
    it('dequeues the head and persists the removal', () => {
      const key = 'openqoe_queue_test_dequeue';
      const queue = new QueueManager(10, true, logger, key);
      const id1 = queue.enqueue([makeEvent('one')]);
      queue.enqueue([makeEvent('two')]);

      const removed = queue.dequeue();
      expect(removed?.id).toBe(id1);
      expect(queue.peek()?.events[0].event_type).toBe('two');
      expect(JSON.parse(localStorage.getItem(key) as string).map((b: any) => b.id)).toEqual(
        [expect.not.stringMatching(id1)]
      );

      queue.clear();
      expect(localStorage.getItem(key)).toBe('[]');
    });

    it('requeues a failed batch at the front with an incremented attempt count', () => {
      const queue = new QueueManager(10, false, logger);
      queue.enqueue([makeEvent('head')]);
      queue.enqueue([makeEvent('second')]);

      const head = queue.peek()!;
      queue.dequeue(); // simulate taking the head for delivery
      queue.requeue(head);

      expect(head.attempts).toBe(1);
      expect(queue.peek()?.events[0].event_type).toBe('head');
      expect(queue.getSize()).toBe(2);
    });

    it('removes a batch by id', () => {
      const queue = new QueueManager(10, false, logger);
      const id = queue.enqueue([makeEvent('gone')]);
      queue.enqueue([makeEvent('kept')]);

      queue.remove(id);
      expect(queue.getSize()).toBe(1);
      expect(queue.peek()?.events[0].event_type).toBe('kept');
    });
  });
});
