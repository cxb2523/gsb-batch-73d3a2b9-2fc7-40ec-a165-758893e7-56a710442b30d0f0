/**
 * Obsidian `requestUrl` stub for the local verification bundle.
 * The scenario scripts drive the response through globalThis.__fakeRequestUrl.
 */
export async function requestUrl(options) {
  const handler = globalThis.__fakeRequestUrl;
  if (typeof handler !== 'function') {
    throw new Error('obsidian-stub: globalThis.__fakeRequestUrl is not configured');
  }
  return handler(options);
}
