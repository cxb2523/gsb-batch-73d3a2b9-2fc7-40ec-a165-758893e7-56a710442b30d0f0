// Unit checks for the session-choice rules in js/player-state.js. No browser, no hls.js:
//
//   node tests/player/state.test.mjs
//
// Each case mirrors a real transition (episode change between differently-shaped ladders, a stale-track
// restoration, an explicit "Off") so the rules are verified even where a browser is unavailable.
import assert from 'node:assert/strict';
import { levelCapIndex, pickAudio, pickSubtitles, langOf } from '../../js/player-state.js';

const results = [];
const test = (name, fn) => {
  try {
    fn();
    results.push(['PASS', name]);
  } catch (err) {
    results.push(['FAIL', `${name}\n      ${err.message.split('\n').join('\n      ')}`]);
  }
};

// Ladders shaped like the local fixtures: s1 has 3 rungs, s2 has 5 and the same heights sit at other indexes.
const S1 = [{ height: 360 }, { height: 720 }, { height: 1080 }];
const S2 = [{ height: 240 }, { height: 360 }, { height: 480 }, { height: 720 }, { height: 1080 }];

test('auto follows the screen, one rung above the physical picture', () => {
  // A 720px-tall picture may use up to 1080p (the sharper master downscales well), but never 4K.
  assert.equal(levelCapIndex(S1, { pictureH: 720 }), 2);
  assert.equal(levelCapIndex(S2, { pictureH: 720 }), 4);
  // A small window drops to the matching rung (one above the physical size).
  assert.equal(levelCapIndex(S1, { pictureH: 300 }), 1); // 360 → 720
  assert.equal(levelCapIndex(S2, { pictureH: 300 }), 2); // 360 → 480 on a denser ladder
});

test('decoder cap lowers but never raises the auto choice', () => {
  assert.equal(levelCapIndex(S1, { pictureH: 2000, decodeCap: 720 }), 1);
  assert.equal(levelCapIndex(S2, { pictureH: 2000, decodeCap: 480 }), 2);
});

test('a manual ceiling survives screen, decoder and ladder changes', () => {
  // Chosen 720p at a laptop window…
  const chosen = 720;
  assert.equal(levelCapIndex(S1, { pictureH: 360, manualHeight: chosen }), 1);
  // …still 720p in full screen (the screen bound rises but the manual ceiling holds).
  assert.equal(levelCapIndex(S1, { pictureH: 2000, manualHeight: chosen }), 1);
  // …still 720p when a decoder probe reports 1080p capable.
  assert.equal(levelCapIndex(S1, { pictureH: 2000, decodeCap: 1080, manualHeight: chosen }), 1);
  // …and 720p on the *next* episode's ladder, where 720 sits at a different index (never above the ceiling,
  // and the screen bound may lower it further in a small window).
  assert.equal(levelCapIndex(S2, { pictureH: 2000, manualHeight: chosen }), 3);
  assert.ok(levelCapIndex(S2, { pictureH: 360, manualHeight: chosen }) <= 3);
});

test('the screen bound may lower a manual ceiling for the moment, but never cross it', () => {
  // Manual 1080p in a tiny window: the screen rule still protects the picture, so 360p is shown…
  assert.equal(levelCapIndex(S1, { pictureH: 300, manualHeight: 1080 }), 1);
  // …but the manual ceiling is untouched: enlarging the window returns to it.
  assert.equal(levelCapIndex(S1, { pictureH: 2000, manualHeight: 1080 }), 2);
});

test('a manual pick absent from the new ladder steps down, never up', () => {
  // 720p picked on a 4K ladder, then an episode whose ladder tops out at 480p.
  const short = [{ height: 240 }, { height: 360 }, { height: 480 }];
  assert.equal(levelCapIndex(short, { pictureH: 2000, manualHeight: 720 }), 2);
  // A ladder that only has heights above the ceiling: the lowest rung is still a step down.
  assert.equal(levelCapIndex([{ height: 1080 }], { pictureH: 2000, manualHeight: 720 }), 0);
});

test('Auto (no manual height) restores the automatic choice', () => {
  assert.equal(levelCapIndex(S1, { pictureH: 2000, manualHeight: null }), 2);
  assert.equal(levelCapIndex(S2, { pictureH: 720, manualHeight: null }), 4);
});

test('empty ladders report no level instead of throwing', () => {
  assert.equal(levelCapIndex([], { pictureH: 720 }), -1);
  assert.equal(levelCapIndex(null, { pictureH: 720 }), -1);
});

// Tracks: s1 orders en/es and en/ja; s2 reverses both.
const S1_AUDIO = [{ lang: 'en', label: 'English' }, { lang: 'ja', label: 'Japanese' }];
const S2_AUDIO = [{ lang: 'ja', label: 'Japanese' }, { lang: 'en', label: 'English' }];
const S1_SUBS = [{ lang: 'en', label: 'English' }, { lang: 'es', label: 'Español' }];
const S2_SUBS = [{ lang: 'es', label: 'Español' }, { lang: 'en', label: 'English' }];

test('subtitles restore by language, not by track index', () => {
  const esOnS1 = pickSubtitles(S1_SUBS, 'es');
  assert.equal(S1_SUBS.indexOf(esOnS1), 1);
  const esOnS2 = pickSubtitles(S2_SUBS, 'es');
  assert.equal(S2_SUBS.indexOf(esOnS2), 0); // same language, different index
  assert.equal(esOnS1.label, esOnS2.label);
});

test('subtitles fall back to English when the saved language is missing', () => {
  assert.equal(pickSubtitles(S1_SUBS, 'fr')?.label, 'English');
  assert.equal(pickSubtitles([], 'en'), null);
});

test('an explicit "Off" stays off', () => {
  assert.equal(pickSubtitles(S1_SUBS, 'off'), null);
  assert.equal(pickSubtitles(S1_SUBS, undefined), null);
});

test('audio restores by language and does not substitute another language', () => {
  assert.deepEqual(pickAudio(S1_AUDIO, 'ja'), S1_AUDIO[1]);
  assert.deepEqual(pickAudio(S2_AUDIO, 'ja'), S2_AUDIO[0]);
  assert.equal(pickAudio(S1_AUDIO, 'fr'), null); // no silent swap to English
  assert.equal(pickAudio(S1_AUDIO, ''), null);
});

test('language codes come from tags, then names', () => {
  assert.equal(langOf({ lang: 'en-US' }), 'en');
  assert.equal(langOf({ name: 'Japanese' }), 'ja');
  assert.equal(langOf({ label: 'Español' }), ''); // unknown name — caller keeps the saved preference
});

let failed = 0;
for (const [status, name] of results) {
  if (status === 'FAIL') failed++;
  console.log(`${status} ${name}`);
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
