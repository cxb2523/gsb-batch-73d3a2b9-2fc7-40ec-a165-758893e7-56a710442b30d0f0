/**
 * jsdom does not implement media playback. Install harmless defaults so the
 * Player's initial source setup doesn't log "Not implemented" errors; individual
 * tests replace these with controllable fakes via `FakeVideo`.
 */
beforeEach(() => {
  const proto = window.HTMLMediaElement.prototype;

  proto.load = jest.fn();
  proto.play = jest.fn(() => Promise.resolve());
  proto.pause = jest.fn();
});
