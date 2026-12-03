// Session-level playback choices, kept out of the DOM so they can be reasoned about (and tested) on their own.
//
// Three choices follow the viewer for the whole watching session — across episodes, audio-edition switches,
// full-screen, picture-in-picture and any re-resolved stream:
//
//   • the quality ceiling  — a manual pick is a *maximum*, never a fixed level index (ladders differ per episode)
//   • the subtitle language — stored by language, resolved against whatever tracks the new stream carries
//   • the audio language    — likewise, with no sticky index into the previous stream's track list
//
// Nothing here touches hls.js directly; watch.js applies the results to the live instance.

export const lang2 = (l) => String(l || '').slice(0, 2).toLowerCase();

// hls.js usually exposes a BCP-47 `lang`; some providers only spell the language out in the rendition name.
const AUDIO_LANGS = {
  english: 'en',
  japanese: 'ja',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  portuguese: 'pt',
  italian: 'it',
  korean: 'ko',
  chinese: 'zh',
  russian: 'ru',
  hindi: 'hi',
  arabic: 'ar',
};

/** Language code for an hls.js track/option, preferring the declared tag over the display name. */
export const langOf = (t) => {
  const code = lang2(t?.lang || t?.srclang || t?.language);
  if (code) return code;
  const name = String(t?.label || t?.name || '')
    .toLowerCase()
    .trim();
  return AUDIO_LANGS[name] || '';
};

/**
 * Index of the highest rendition allowed by the current limits.
 *
 * `pictureH` is the picture's physical height (CSS pixels × DPR). The screen rule allows one rung above it,
 * because a downscaled sharper master beats a native softer one — but never a rung above `manualHeight`, the
 * viewer's ceiling, and never above what the decoder accepts. When no rung is at or below the ceiling (a shorter
 * episode's ladder, a manual pick the new stream doesn't offer) the *lowest* rung is returned: it always steps
 * down, never up. A manual ceiling therefore cannot be escaped by resizing, full screen, a decoder probe or an
 * episode change — only clearing it (`manualHeight = null`) restores the automatic choice.
 *
 * @param {Array<{height?: number}>} levels   hls.js levels, in manifest order
 * @param {{pictureH?: number, decodeCap?: number, manualHeight?: number|null}} limits
 * @returns {number} level index (−1 when the ladder is empty)
 */
export function levelCapIndex(levels, { pictureH = 0, decodeCap = Infinity, manualHeight = null } = {}) {
  if (!levels?.length) return -1;
  const order = levels.map((l, i) => ({ i, h: Number(l.height) || 0 })).sort((a, b) => a.h - b.h);
  let k = order.findIndex((l) => l.h >= pictureH * 0.95);
  if (k < 0) k = order.length - 1;
  k = Math.min(order.length - 1, k + 1); // one rung above the physical picture
  const ceiling = Math.min(order[k].h, Number(decodeCap) || Infinity, manualHeight ? Number(manualHeight) : Infinity);
  let cap = order[0].i;
  for (const l of order) {
    if (l.h <= ceiling) cap = l.i;
    else break;
  }
  return cap;
}

/** First option whose language matches `want` exactly (2-letter, case-insensitive), or null. */
export function findTrack(options, want) {
  if (!options?.length || !want || want === 'off') return null;
  const w = lang2(want);
  return options.find((o) => langOf(o) === w) || null;
}

/**
 * Subtitle choice for a stream: an explicit "off" always wins; otherwise the saved language, falling back to
 * English (the track most viewers want) when this episode doesn't carry it. Returning null means "no subtitles",
 * and it is the caller's job not to overwrite the saved language with the fallback.
 */
export function pickSubtitles(options, wantLang) {
  if (!options?.length || !wantLang || wantLang === 'off') return null;
  return findTrack(options, wantLang) || findTrack(options, 'en');
}

/**
 * Audio choice for a stream. Deliberately no English fallback: the viewer picked a language, and if this episode
 * lacks it the manifest's own default is better than silently switching to another language. `null` tells the
 * caller to leave the player's current rendition alone (which also keeps the preference for the next episode).
 */
export function pickAudio(options, wantLang) {
  return findTrack(options, wantLang);
}
