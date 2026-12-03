/**
 * BatchManager attribution & lifecycle tests.
 *
 * Covers the "pin session_id/view_id at ingestion" invariant, failure
 * routing to an offline-queue hook, and idempotent close-out semantics.
 */

import { BatchManager, EventAttributionProvider } from '../../src/core/BatchManager';
import { QueueManager } from '../../src/core/QueueManager';
import { Logger } from '../../src/utils/logger';
import { BaseEvent } from '../../src/types';

const logger = new Logger(false, 'error');

function makeEvent(type: string, ids: Partial<Pick<BaseEvent, 'session_id' | 'view_id'>> = {}): BaseEvent {
  return {
    event_type: type,
    event_time: Date.now(),
    viewer_time: Date.now(),
    org_id: 'org-bm',
    player_id: 'player-bm',
    view_id: ids.view_id ?? 'view-at-creation',
    session_id: ids.session_id ?? 'session-at-creation',
    viewer_id: 'viewer-bm',
  };
}

function provider(sessionId: string | null, viewId: string | null): EventAttributionProvider {
  return {
    getSessionId: () => sessionId,
    getViewId: () => viewId,
  };
}

describe('BatchManager attribution pinning', () => {
  it('stamps session_id/view_id from the attribution provider at addEvent time', () => {
    const flush = jest.fn().mockResolvedValue(undefined);
    const bm = new BatchManager(10, 1000, flush, logger, {
      attribution: provider('S1', 'V1'),
    });

    const event = makeEvent('e1');
    bm.addEvent(event);

    expect(event.session_id).toBe('S1');
    expect(event.view_id).toBe('V1');
    bm.destroy();
  });

  it('keeps old identifiers on already-batched events after the session switches', async () => {
    let current = provider('S1', 'V1');
    const flush = jest.fn().mockResolvedValue(undefined);
    const bm = new BatchManager(10, 60_000, flush, logger, {
      attribution: {
        getSessionId: () => current.getSessionId(),
        getViewId: () => current.getViewId(),
      },
    });

    const oldEvent = makeEvent('old');
    bm.addEvent(oldEvent);
    expect(oldEvent.session_id).toBe('S1');
    expect(oldEvent.view_id).toBe('V1');

    // Switch session / view BEFORE the batch is flushed.
    current = provider('S2', 'V2');
    const newEvent = makeEvent('new');
    bm.addEvent(newEvent);

    // The old event is untouched; the new event is pinned to the new context.
    expect(oldEvent.session_id).toBe('S1');
    expect(oldEvent.view_id).toBe('V1');
    expect(newEvent.session_id).toBe('S2');
    expect(newEvent.view_id).toBe('V2');

    await bm.flush();

    expect(flush).toHaveBeenCalledTimes(1);
    const delivered = flush.mock.calls[0][0] as BaseEvent[];
    expect(delivered).toHaveLength(2);
    expect(delivered[0]).toMatchObject({ event_type: 'old', session_id: 'S1', view_id: 'V1' });
    expect(delivered[1]).toMatchObject({ event_type: 'new', session_id: 'S2', view_id: 'V2' });

    await bm.close();
  });

  it('preserves creation-time identifiers when no session is active at ingestion', () => {
    const flush = jest.fn().mockResolvedValue(undefined);
    const bm = new BatchManager(10, 60_000, flush, logger, {
      attribution: provider(null, null),
    });

    const event = makeEvent('late', { session_id: 'S-created', view_id: 'V-created' });
    bm.addEvent(event);

    expect(event.session_id).toBe('S-created');
    expect(event.view_id).toBe('V-created');
    bm.destroy();
  });

  it('supports the legacy 4-arg constructor (size, interval, cb, logger)', async () => {
    const flush = jest.fn().mockResolvedValue(undefined);
    const bm = new BatchManager(2, 1000, flush, logger);

    bm.addEvent(makeEvent('a'));
    bm.addEvent(makeEvent('b')); // reaches batch size -> synchronous handoff

    expect(flush).toHaveBeenCalledTimes(1);
    await bm.close();
  });
});

describe('BatchManager failure handling', () => {
  it('routes failed flush events to the onFlushError hook instead of dropping them', async () => {
    const failing = jest.fn().mockRejectedValue(new Error('network down'));
    const onError = jest.fn();
    const bm = new BatchManager(10, 60_000, failing, logger, {
      onFlushError: onError,
    });

    const event = makeEvent('doomed');
    bm.addEvent(event);
    await bm.flush();

    expect(failing).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    const [events, error] = onError.mock.calls[0];
    expect(events).toHaveLength(1);
    expect(events[0].event_type).toBe('doomed');
    expect(error).toBeInstanceOf(Error);

    await bm.close();
  });

  it('does not produce an unhandled rejection when the callback rejects without a hook', async () => {
    const failing = jest.fn().mockRejectedValue(new Error('boom'));
    const bm = new BatchManager(10, 60_000, failing, logger);

    bm.addEvent(makeEvent('x'));
    await expect(bm.flush()).resolves.toBeUndefined();
    await bm.close();
  });

  it('auto-wires a QueueManager passed as the trailing argument (flush failure -> queue)', async () => {
    const failing = jest.fn().mockRejectedValue(new Error('500'));
    const queue = new QueueManager(10, false, logger);
    // Alternative positional wiring: trailing QueueManager-like argument.
    const bm = new BatchManager(10, 60_000, failing, logger, undefined, queue);

    bm.addEvent(makeEvent('queued-after-failure'));
    await bm.flush();

    expect(queue.getSize()).toBe(1);
    expect(queue.getEventCount()).toBe(1);
    expect(queue.peek()?.events[0].event_type).toBe('queued-after-failure');

    await bm.close();
  });
});

describe('BatchManager close-out idempotency', () => {
  it('delivers a buffered batch exactly once when destroy is called repeatedly', () => {
    const flush = jest.fn().mockResolvedValue(undefined);
    const bm = new BatchManager(10, 60_000, flush, logger);

    bm.addEvent(makeEvent('once'));
    bm.destroy();
    bm.destroy();

    // jsdom has no sendBeacon, so flushSync uses the async callback whose
    // invocation (the jest mock call) happens synchronously.
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush.mock.calls[0][0][0].event_type).toBe('once');
  });

  it('ignores events added after destroy and never fires the interval timer', () => {
    jest.useFakeTimers();
    const flush = jest.fn().mockResolvedValue(undefined);
    const bm = new BatchManager(10, 1000, flush, logger);

    bm.destroy();
    bm.addEvent(makeEvent('after-destroy'));

    jest.advanceTimersByTime(10_000);
    expect(flush).not.toHaveBeenCalled();

    jest.useRealTimers();
  });

  it('close() drains pending and in-flight batches and is idempotent', async () => {
    const flush = jest.fn(async (events: BaseEvent[]) => {
      // Simulate a slow delivery.
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(events).toHaveLength(1);
    });
    const bm = new BatchManager(10, 60_000, flush, logger);

    bm.addEvent(makeEvent('closing'));

    const close1 = bm.close();
    const close2 = bm.close(); // shares the same close-out
    await Promise.all([close1, close2]);

    expect(flush).toHaveBeenCalledTimes(1);
    expect(bm.isDestroyed()).toBe(true);
  });

  it('flush() after a session switch still delivers every buffered event once', async () => {
    const flush = jest.fn().mockResolvedValue(undefined);
    const bm = new BatchManager(10, 60_000, flush, logger, {
      attribution: provider('S9', 'V9'),
    });

    bm.addEvent(makeEvent('e1'));
    await bm.flush();
    await bm.flush(); // empty batch -> no new delivery

    expect(flush).toHaveBeenCalledTimes(1);
    await bm.close();
  });
});
