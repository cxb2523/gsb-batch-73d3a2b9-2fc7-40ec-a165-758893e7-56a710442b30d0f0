# Comet — local verification

This directory contains dependency-free verification for the effect-chain and
voice-lifecycle fixes in [`../modules/synth.mjs`](../modules/synth.mjs).

## Run the unit/invariant suite (recommended)

Requires Node.js >= 20 (developed with Node 24). No `npm install` needed.

```sh
npm test
# or directly:
node --test tests/synth.test.mjs
```

The suite uses [`audio-mock.mjs`](./audio-mock.mjs), a small recorded Web Audio
graph mock, and asserts the exact connection topology:

- **A1 — effect-chain switching is a repeatable single path.**
  Toggling the waveshaper (`none` → `distorsion` → `none`, plus oversample
  changes and repeated rebuilds) and switching convolver types always leaves
  exactly one serial path
  `compressor → [waveshaper] → envelope → [convolver] → analyser → destination`.
  The default `none` stages are true bypass links; stale parallel links are
  removed on every rebuild.
- **A2 — late convolver loading.**
  Selecting an impulse type whose buffer has not loaded yet stays on the dry
  `envelope → analyser` bypass. When `load_convolver(name, buffer)` lands and
  that type is still the current selection, `rebuild_chain()` automatically
  inserts `envelope → convolver → analyser`. Loading a *different* impulse or
  changing the selection away does not hijack the current chain.
- **A3 — same-id voice rebuild.**
  Calling `add_voice` with an id that already exists recycles the old voice
  (`remove_voice`) **before** constructing/starting the replacement. The test
  verifies the old oscillators are stopped and all old nodes disconnected, the
  stop event is ordered before the new oscillator start, and only one
  `voice.filter → compressor` edge remains.
- **A4 — `remove_voice` releases everything.**
  Every oscillator (`osc1`/`osc2`), mix gain (`mix1`/`mix2`), velocity gain and
  filter are stopped/disconnected and the id is removed from `voices`.
  Release → re-press the same id repeatedly leaves exactly one voice.

The same scenarios are also exercised against the **real** Web Audio
implementation in headless Chrome via the browser check below.

## Run the real-browser check

```sh
npm run test:browser
```

This starts a tiny static server for the repository, launches the installed
Chrome/Edge in headless mode with a **dedicated temporary user-data directory**,
renders [`browser/chain-check.html`](./browser/chain-check.html) against the
real `AudioContext`, and reads the PASS/FAIL report from `--dump-dom` output
(no dependencies; works offline). The browser exits on its own; as a backstop
the runner cleans up only the process tree it spawned (by recorded PID) and
removes the temporary profile.

To run the browser check manually instead:

```sh
npm run serve          # serves the repo at http://127.0.0.1:8080
# open http://127.0.0.1:8080/tests/browser/chain-check.html
```

There is also an optional deeper audio-render page,
[`browser/audio-render-check.html`](./browser/audio-render-check.html), which
renders the graph with a real `OfflineAudioContext` and checks the samples that
reach the destination: non-silent output through the bypass / waveshaper /
late-convolver / full-chain topologies, digital silence after `remove_voice`,
and one surviving voice after a same-id rebuild. Open it in a normal browser
via `npm run serve` (it is async, so it is not part of the one-shot
`--dump-dom` runner); append `?cases=123` to run a subset.

## Manual page check (A5 — existing interaction unchanged)

```sh
npm run serve
# open http://127.0.0.1:8080/index.html
```

Then verify the original workflows: mouse/touch on the canvas, the A–P keyboard
row, MIDI input, and the OSC / FIL / COM / WAV / ENV / CON / ANA panels. In
particular: open **WAV**, switch Curve `none → Distorsion → none` several times
while holding a key; open **CON** and switch impulse types (including selecting
one immediately after page load while its file is still decoding); release and
quickly re-press the same key — only one voice should be heard.

Note: `index.html` loads jQuery and palette.js from jsDelivr CDN, so the full
page needs network access for those two scripts. The synth module and all
verification suites are fully local and do not depend on the CDN.
