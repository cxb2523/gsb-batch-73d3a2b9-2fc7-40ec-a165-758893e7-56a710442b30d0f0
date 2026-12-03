/**
 * End-to-end session attribution & offline queue tests.
 *
 * Exercises the full SDK pipeline (OpenQoE -> EventCollector ->
 * BatchManager -> Transport -> QueueManager -> mocked fetch/localStorage)
 * and maps directly to acceptance checks A1-A4:
 *
 *  A1: switching session/player leaves already-batched events on the old ids
 *  A2: a queue restored from localStorage is never re-stamped with the live session
 *  A3: failed flush sends events to the offline queue and they recover later
 *  A4: repeated endSession/destroy closes out exactly once (no duplicates)
 *
 * All network access is a local jest mock of global fetch; persistence uses the
 * jsdom-backed localStorage.
 */

import { OpenQoE } from '../../src/OpenQoE';
import { OpenQoEConfig, BaseEvent } from '../../src/types';

const ENDPOINT = 'https://ingest.example.com/v2/events';
const QUEUE_KEY = 'openqoe_queue';

type FetchMock = jest.Mock;

function jsonResponse(status: number, body: unknown = {}): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Internal Server Error',
    async json(): Promise<unknown> {
      return body;
    },
  };
}

function payloadsFromCalls(calls: any[][]): Array<{ events: BaseEvent[] }> {
  return calls.map(([, init]) => JSON.parse(init.body as string));
}

function eventsFromFetch(fetchMock: FetchMock): BaseEvent[] {
  return payloadsFromCalls(fetchMock.mock.calls as any[][]).flatMap(
    (p) => p.events,
  );
}

describe('OpenQoE session attribution & offline queue (A1-A4)', () => {
  let fetchMock: FetchMock;
  let sdks: OpenQoE[];

  beforeEach(() => {
    localStorage.clear();
    sdks = [];

    fetchMock = jest.fn(async (_url?: string, _init?: any) =>
      jsonResponse(200, { accepted: true }),
    );
    (globalThis as any).fetch = fetchMock;
  });

  afterEach(async () => {
    // Every SDK created in a test must be torn down (removes window
    // listeners and retry timers).
    await Promise.all(
      sdks.map((sdk) => sdk.destroy().catch(() => undefined)),
    );
    sdks = [];
    jest.restoreAllMocks();
  });

  function createSdk(overrides: Partial<OpenQoEConfig> = {}): OpenQoE {
    const sdk = new OpenQoE({
      orgId: 'org-attribution',
      playerId: 'player-attribution',
      endpointUrl: ENDPOINT,
      // Keep batches buffered unless we explicitly flush, and keep retry
      // backoff timers at zero so failure/recovery tests are deterministic.
      batchSize: 100,
      batchInterval: 60_000,
      maxQueueSize: 10,
      retryConfig: {
        maxRetries: 5,
        initialDelay: 0,
        backoffMultiplier: 1,
        maxBackoff: 0,
      },
      debug: false,
      logLevel: 'error',
      ...overrides,
    });
    sdks.push(sdk);
    return sdk;
  }

  /** Wait for all pending microtasks/macrotasks (zero-delay timers). */
  async function settle(ms = 0): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await Promise.resolve();
  }

  describe('A1: session/player switch preserves attribution of batched events', () => {
    it('reports old events under the old session/view and new events under the new one', async () => {
      const sdk = createSdk();

      const oldSession = sdk.getSessionId() as string;
      const oldView = sdk.getViewId() as string;
      expect(oldSession).toBeTruthy();
      expect(oldView).toBeTruthy();

      // Event recorded and sitting in the in-memory batch (no flush yet).
      await sdk.trackEvent('old_event', { phase: 'before-switch' });
      expect(sdk.getQueueManager().getSize()).toBe(0);
      expect(sdk.getQueueManager().getEventCount()).toBe(0);

      // Rotate session (public API) and switch the attached player.
      const newSession = sdk.startSession();
      expect(newSession).not.toBe(oldSession);

      const video = document.createElement('video');
      sdk.attachPlayer('html5', video, {
        videoId: 'video-after-switch',
        videoTitle: 'After switch',
      });
      const viewAfterPlayerSwitch = sdk.getViewId() as string;
      expect(viewAfterPlayerSwitch).toBeTruthy();
      expect(viewAfterPlayerSwitch).not.toBe(oldView);
      // Player switch opens a new view within the same new session.
      expect(sdk.getSessionId()).toBe(newSession);

      await sdk.trackEvent('new_event', { phase: 'after-switch' });

      // Explicit flush after the switch (as the acceptance trigger describes).
      await sdk.flush();

      const events = eventsFromFetch(fetchMock);
      const oldEvent = events.find((e) => e.event_type === 'old_event');
      const newEvent = events.find((e) => e.event_type === 'new_event');

      expect(oldEvent).toBeDefined();
      expect(newEvent).toBeDefined();

      // The already-batched event keeps the attribution pinned at ingestion.
      expect(oldEvent!.session_id).toBe(oldSession);
      expect(oldEvent!.view_id).toBe(oldView);
      expect(oldEvent!.session_id).not.toBe('unknown');

      // The event ingested after the switch carries the new identity.
      expect(newEvent!.session_id).toBe(newSession);
      expect(newEvent!.view_id).toBe(viewAfterPlayerSwitch);

      // Exactly one POST carrying the two mixed-attribution events.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const payload = payloadsFromCalls(fetchMock.mock.calls)[0];
      expect(payload.events).toHaveLength(2);

      // Successful send drained the queue and persisted the empty state.
      expect(sdk.getQueueManager().getSize()).toBe(0);
      expect(JSON.parse(localStorage.getItem(QUEUE_KEY) as string)).toEqual([]);
    });

    it('keeps old attribution when endSession closes the batch without an intervening flush', async () => {
      const sdk = createSdk();
      const session = sdk.getSessionId() as string;
      const view = sdk.getViewId() as string;

      await sdk.trackEvent('watched_segment', { playing_time: 12_000 });

      // endSession is the single close-out; the event was pinned at ingestion.
      await sdk.endSession();

      const events = eventsFromFetch(fetchMock);
      const sent = events.find((e) => e.event_type === 'watched_segment')!;
      expect(sent.session_id).toBe(session);
      expect(sent.view_id).toBe(view);
      expect(sdk.getSessionId()).toBeNull();
    });
  });

  describe('A2: offline queue recovery never rewrites session identity', () => {
    it('sends a localStorage-restored batch with its persisted session_id/view_id', async () => {
      const staleSession = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
      const staleView = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';

      const persistedQueue = [
        {
          id: 'persisted-batch-1',
          timestamp: Date.now() - 60_000,
          attempts: 0,
          events: [
            {
              event_type: 'offline_heartbeat',
              event_time: Date.now() - 50_000,
              viewer_time: Date.now() - 50_000,
              org_id: 'org-attribution',
              player_id: 'player-attribution',
              session_id: staleSession,
              view_id: staleView,
              viewer_id: 'viewer-stable',
              data: { playing_time: 30_000 },
            } satisfies BaseEvent,
          ],
        },
      ];
      localStorage.setItem(QUEUE_KEY, JSON.stringify(persistedQueue));

      // Constructing the SDK loads the queue and the Transport pumps it.
      const sdk = createSdk();
      const liveSession = sdk.getSessionId() as string;
      expect(liveSession).toBeTruthy();
      expect(liveSession).not.toBe(staleSession);

      // Await the constructor-triggered pump chain deterministically.
      await sdk.flushQueue();
      await settle();

      const events = eventsFromFetch(fetchMock);
      const recovered = events.find((e) => e.event_type === 'offline_heartbeat');
      expect(recovered).toBeDefined();
      expect(recovered!.session_id).toBe(staleSession);
      expect(recovered!.view_id).toBe(staleView);
      expect(recovered!.session_id).not.toBe(liveSession);
      expect(recovered!.data).toEqual({ playing_time: 30_000 });

      // Recovery succeeded -> batch removed and storage rewritten empty.
      expect(sdk.getQueueManager().getSize()).toBe(0);
      expect(JSON.parse(localStorage.getItem(QUEUE_KEY) as string)).toEqual([]);
    });
  });

  describe('A3: flush/send failure enters the offline queue and recovers', () => {
    it('retains the failed batch with original ids and resends after recovery', async () => {
      let networkHealthy = false;
      fetchMock.mockImplementation(async (_url, init) => {
        const body = JSON.parse((init as any).body as string);
        void body;
        if (!networkHealthy) {
          return jsonResponse(500, { error: 'internal' });
        }
        return jsonResponse(200, { accepted: true });
      });

      const sdk = createSdk({ maxQueueSize: 10 });
      const session = sdk.getSessionId() as string;
      const view = sdk.getViewId() as string;

      await sdk.trackEvent('flaky_heartbeat', { playing_time: 5_000 });
      await sdk.endSession();

      // First delivery attempts failed: the batch must be in the QueueManager
      // (and persisted), not dropped.
      const queue = sdk.getQueueManager();
      expect(queue.getSize()).toBe(1);
      expect(queue.getEventCount()).toBe(1);
      const retained = queue.peek()!;
      expect(retained.events[0].event_type).toBe('flaky_heartbeat');
      expect(retained.events[0].session_id).toBe(session);
      expect(retained.events[0].view_id).toBe(view);

      const persisted = JSON.parse(localStorage.getItem(QUEUE_KEY) as string);
      expect(persisted).toHaveLength(1);
      expect(persisted[0].events[0].session_id).toBe(session);

      // Network recovers: an explicit queue pump (equivalent to the online
      // event handler) sends the retained batch once successfully.
      networkHealthy = true;
      await sdk.flushQueue();
      await settle();

      expect(queue.getSize()).toBe(0);
      expect(JSON.parse(localStorage.getItem(QUEUE_KEY) as string)).toEqual([]);

      // Every wire attempt carried the pinned identity; the successful one
      // is present and the event was never re-stamped to another session.
      const allSent = eventsFromFetch(fetchMock).filter(
        (e) => e.event_type === 'flaky_heartbeat',
      );
      expect(allSent.length).toBeGreaterThanOrEqual(1);
      for (const e of allSent) {
        expect(e.session_id).toBe(session);
        expect(e.view_id).toBe(view);
      }

      const successCalls = fetchMock.mock.calls.filter(([, init]) => {
        // The mock records responses implicitly; instead verify the last
        // payload delivery by checking queue drain happened (above) and that
        // at least one fetch call occurred after recovery.
        return !!init;
      });
      expect(successCalls.length).toBeGreaterThan(0);
    });

    it('queues events when offline and flushes them on the online event', async () => {
      const sdk = createSdk();
      const session = sdk.getSessionId() as string;

      // Simulate offline.
      Object.defineProperty(window.navigator, 'onLine', {
        configurable: true,
        get: () => false,
      });

      await sdk.trackEvent('offline_event');
      await sdk.endSession();

      // Offline: no HTTP attempt, event durable in queue + localStorage.
      expect(fetchMock).not.toHaveBeenCalled();
      expect(sdk.getQueueManager().getSize()).toBe(1);
      expect(
        JSON.parse(localStorage.getItem(QUEUE_KEY) as string)[0].events[0]
          .session_id,
      ).toBe(session);

      // Back online: restore navigator state and dispatch the browser event.
      Object.defineProperty(window.navigator, 'onLine', {
        configurable: true,
        get: () => true,
      });
      window.dispatchEvent(new window.Event('online'));
      await settle(10);

      const events = eventsFromFetch(fetchMock);
      const sent = events.find((e) => e.event_type === 'offline_event')!;
      expect(sent.session_id).toBe(session);
      expect(sdk.getQueueManager().getSize()).toBe(0);
    });
  });

  describe('A4: repeated endSession / destroy close out exactly once', () => {
    it('calls the endpoint once when endSession is invoked twice', async () => {
      const sdk = createSdk();
      await sdk.trackEvent('once_end_session');

      await sdk.endSession();
      await sdk.endSession();
      await settle();

      const events = eventsFromFetch(fetchMock).filter(
        (e) => e.event_type === 'once_end_session',
      );
      expect(events).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sdk.getQueueManager().getSize()).toBe(0);
      expect(JSON.parse(localStorage.getItem(QUEUE_KEY) as string)).toEqual([]);
    });

    it('sends pending events exactly once when destroy is invoked twice', async () => {
      const sdk = createSdk();
      await sdk.trackEvent('once_destroy');

      const first = sdk.destroy();
      const second = sdk.destroy();
      await Promise.all([first, second]);
      await settle();

      const events = eventsFromFetch(fetchMock).filter(
        (e) => e.event_type === 'once_destroy',
      );
      expect(events).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sdk.getQueueManager().getSize()).toBe(0);
      expect(JSON.parse(localStorage.getItem(QUEUE_KEY) as string)).toEqual([]);
    });

    it('endSession followed by destroy does not duplicate the batch', async () => {
      const sdk = createSdk();
      await sdk.trackEvent('end_then_destroy');

      await sdk.endSession();
      await sdk.destroy();
      await settle();

      const events = eventsFromFetch(fetchMock).filter(
        (e) => e.event_type === 'end_then_destroy',
      );
      expect(events).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sdk.getQueueManager().getSize()).toBe(0);
    });
  });
});
