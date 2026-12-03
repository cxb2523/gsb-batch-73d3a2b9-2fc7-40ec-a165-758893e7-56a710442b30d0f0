/**
 * `src/types/hls.js.ts` is a type-only declaration file, but TypeScript emits a
 * runtime `export default` for it, so importing it in tests fails with
 * `ReferenceError: Hls is not defined`. Tests that don't drive HLS use this
 * stand-in.
 */
const Hls = {
  isSupported: () => false,
  Events: {
    MEDIA_ATTACHED: 'hlsMediaAttached',
    MANIFEST_PARSED: 'hlsManifestParsed',
    SUBTITLE_TRACKS_UPDATED: 'hlsSubtitleTracksUpdated',
    AUDIO_TRACKS_UPDATED: 'hlsAudioTracksUpdated',
    ERROR: 'hlsError',
  },
  ErrorTypes: {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError',
  },
};

module.exports = Hls;
module.exports.default = Hls;
