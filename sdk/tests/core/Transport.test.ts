/**
 * Transport tests: serialized queue pumping, exactly-once handoff under
 * concurrent sends, and failure retention / recovery.
 */

import { Transport } from '../../src/core/Transport';
import { QueueManager } from '../../src/core/QueueManager';
import { RetryManager } from '../../src/core/RetryManager';
import { Logger } from '../../src/utils/logger';
import { BaseEvent } from '../../src/types';

const logger = new Logger(false, 'error');
const URL = 'https://ingest.example.com/v2/events';

function makeEvent(type: string, sessionId = 'sess-t'): BaseEvent {
  return {
    event_type: type,
    event_time: 1,
    viewer_time: 1,
    org_id: 'org-t',
    player_id: 'player-t',
    session_id: sessionId,
    view_id: 'view-t',
    viewer_id: 'viewer-t',
  };
}

function response(status: number): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    async json(): Promise<unknown> {
      return {};
    },
  };
}

describe('Transport', () => {
  let fetchMock: jest.Mock;
  let transports: Transport[];

  beforeEach(() => {
    transports = [];
    fetchMock = jest.fn(async () => response(200));
    (globalThis as any).fetch = fetchMock;
  });

  afterEach(() => {
    transports.forEach((t) => t.destroy());
  });

  function createTransport(maxRetries = 5): {
    transport: Transport;
    queue: QueueManager;
  } {
    const queue = new QueueManager(100, false, logger);
    const retry = new RetryManager(logger, {
      maxRetries,
      initialDelay: 0,
      backoffMultiplier: 1,
      maxBackoff: 0,
    });
    const transport = new Transport(URL, retry, queue, logger);
    transports.push(transport);
    return { transport, queue };
  }

  it('sends concurrent batches exactly once each through the serialized pump', async () => {
    const { transport, queue } = createTransport();

    await Promise.all([
      transport.send([makeEvent('alpha')]),
      transport.send([makeEvent('beta')]),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(queue.getSize()).toBe(0);

    const sentTypes = fetchMock.mock.calls
      .map(([, init]) => JSON.parse(init.body).events[0].event_type as string)
      .sort();
    expect(sentTypes).toEqual(['alpha', 'beta']);
  });

  it('retains a failed head batch with its identifiers and resends on the next pump', async () => {
    let healthy = false;
    fetchMock.mockImplementation(async () =>
      healthy ? response(200) : response(500),
    );

    const { transport, queue } = createTransport();
    const event = makeEvent('flaky', 'session-pinned');

    await transport.send([event]);

    // First attempt failed: batch stays at the queue head (not dropped).
    expect(queue.getSize()).toBe(1);
    expect(queue.peek()?.events[0].session_id).toBe('session-pinned');
    expect(queue.peek()?.attempts).toBe(1);

    // Recovery pump sends the same event with its original identity.
    healthy = true;
    await transport.processQueue();

    expect(queue.getSize()).toBe(0);
    const bodies = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(init.body) as { events: BaseEvent[] },
    );
    const successful = bodies.filter((b) =>
      b.events.some((e) => e.event_type === 'flaky'),
    );
    expect(successful.length).toBeGreaterThanOrEqual(1);
    for (const body of successful) {
      expect(body.events[0].session_id).toBe('session-pinned');
    }
  });

  it('discards a batch on a permanent 4xx error per the retry policy', async () => {
    fetchMock.mockResolvedValue(response(400));
    const { transport, queue } = createTransport();

    await transport.send([makeEvent('bad-request')]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(queue.getSize()).toBe(0);
  });

  it('does not send while offline and pumps after the online handler', async () => {
    const { transport, queue } = createTransport();
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });

    await transport.send([makeEvent('offline')]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(queue.getSize()).toBe(1);

    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
    window.dispatchEvent(new window.Event('online'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(queue.getSize()).toBe(0);
  });
});
