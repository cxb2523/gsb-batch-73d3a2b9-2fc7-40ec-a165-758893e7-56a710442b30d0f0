export interface PendingFetch {
  url: string;
  resolve: (response: unknown) => void;
}

export interface FetchController {
  fetchMock: jest.Mock;
  pending: PendingFetch[];
  resolve: (index: number, response: unknown) => Promise<void>;
}

/**
 * Replaces global.fetch with a mock whose responses are resolved manually,
 * so tests can interleave user actions with in-flight requests.
 */
export function installDeferredFetch(): FetchController {
  const pending: PendingFetch[] = [];
  const fetchMock = jest.fn(
    (url: string) =>
      new Promise(resolve => {
        pending.push({url, resolve});
      })
  );
  const globalWithFetch = globalThis as unknown as {
    fetch: (...args: unknown[]) => Promise<unknown>;
  };
  globalWithFetch.fetch = fetchMock as unknown as (
    ...args: unknown[]
  ) => Promise<unknown>;

  const {act} = require('react') as typeof import('react');
  return {
    fetchMock,
    pending,
    resolve: (index: number, response: unknown) =>
      act(async () => {
        pending[index].resolve(response);
      }),
  };
}

/** Replaces global.fetch with an auto-resolving mock. */
export function installAutoFetch(
  handler: (url: string) => unknown
): jest.Mock {
  const fetchMock = jest.fn(async (url: string) => handler(url));
  const globalWithFetch = globalThis as unknown as {
    fetch: (...args: unknown[]) => Promise<unknown>;
  };
  globalWithFetch.fetch = fetchMock as unknown as (
    ...args: unknown[]
  ) => Promise<unknown>;
  return fetchMock;
}

export function twitchVideoResponse(
  video: number,
  createdAt: string,
  duration = '1h0m0s'
): {data: Array<{id: string; created_at: string; duration: string}>} {
  return {
    data: [
      {
        id: String(video),
        created_at: createdAt,
        duration,
      },
    ],
  };
}
