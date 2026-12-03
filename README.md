# Cave Story Sound Test

[Try the demo online!](https://castholm.github.io/cave-story-sound-test-demo)

This is a web reimplementation the audio engine used by *Cave Story*, written in TypeScript and with no external
production dependencies.

## Background

*Cave Story* (originally released as <ruby>洞窟物語 <rp>(</rp><rt>Dōkutsu Monogatari</rt><rp>)</ruby>) is a 2004
freeware PC game developed and published by Daisuke "Pixel" Amaya of Studio Pixel and has been cited by many as being
one of the core titles that ended up kickstarting what is now the modern indie game scene. You can download and play
the game through the [*Cave Story Tribute Site*](https://www.cavestory.org/download/cave-story.php).

Notably, instead of playing back plain audio files or using MIDI, *Cave Story* opted to use a custom audio engine for
its sound effects and music, lending the game a very characteristic and distinctive retro sound. Said audio engine
consists of [*PixTone*](https://www.cavestory.org/pixels-works/pixtone.php), which synthesizes sound effects, and
[*Organya*](https://www.cavestory.org/pixels-works/org-maker.php), which plays back sequenced music. In 2018, [the
source code for an updated version of *Organya*](https://github.com/shbow/organya) was published to GitHub.

In early 2021, I began development on a reimplementation of the entire *Cave Story* game engine for the web, inspired
by projects such as [*doukutsu-rs*](https://github.com/doukutsu-rs/doukutsu-rs) and the (sadly taken down) *CSE2*
engine. While I did manage to get some very rudimentary gameplay going, I eventually lost interest in the herculean
task that would be reimplementing the entire game and decided to scope down to just focus on the audio engine, which
intrigued me and presented a good opportunity to learn my way around the modern Web Audio API.

## Developing and building the project

After cloning this repo, run `npm install` to install all dependencies necessary to develop and build the web app.

**This repo does not include the proprietary *Cave Story* sound effect and music binary data that is required for the
web app to function correctly.** Instead, you must manually extract this data from the *Cave Story* executable to the
appropriate location in `src` by following these steps:

1. Download the [Japanese](https://studiopixel.jp/binaries/dou_1006.zip) or [English
   pre-patched](https://www.cavestory.org/downloads/cavestoryen.zip) version of *Cave Story* and extract the files.
2. Open the extracted `Doukutsu.exe` using 7zip or an equivalent tool and extract the contents of `.rsrc/1041/WAVE`
   and `.rsrc/1041/ORG` to `src/data/WAVE` and `src/data/ORG` respectively.
3. Copy `ExtractPixToneParameters.ps1` from the `scripts` directory to the directory in which `Doukutsu.exe` resides
   and run it using PowerShell. A file named `PIXTONEPARAMS` will be created. Move or copy it to `src/data`.

To test the web app while developing, run `npm run dev` to start a development server on port 5173 on localhost which
will watch the `src` directory for changes and serve the most recent version of all files.

To build a minified and optimized build, run `npm run build`, which will output everything to `dst`, ready to be
published. To preview this build, run `npm run preview` to open a server on port 4173 on localhost.

## Music selection concurrency

The music panel's "select -> load -> apply -> play/pause" chain is coordinated by
[`src/music/MusicSelectionController.ts`](src/music/MusicSelectionController.ts). Every change of the song
dropdown is a new load intent with a monotonic identity; only the result of the latest intent is allowed to write
the `OrganyaMusicPlayer`. Results of superseded selections, and of selections cancelled by Stop, are discarded
before they can touch the current song, playback state or position.

A few guarantees follow from that design:

- **One freshness gate for cache hits and cache misses.** Successfully parsed songs are kept in a
  `Map` cache, but a cached song goes through the same "is this intent still the latest?" check as a
  network-loaded one before being applied.
- **Failures stay on the previous usable state.** When the fetch returns a non-ok response or parsing throws,
  the failed result is never assigned to the player; the dropdown is rolled back to the last committed song and
  the error is shown in the existing `.status` area and/or written to the console.
- **Stop cancels the pending switch.** Pressing Stop while a song is loading clears the active intent, calls
  `pause()` and resets the position to `0`, and rolls the dropdown back to the committed song. Any late load
  result then fails the gate and cannot resume playback.
- The `OrganyaMusicPlayer` song/state/position semantics and the Cave Story percussion instrument correction
  (now in [`src/music/loadOrganyaSong.ts`](src/music/loadOrganyaSong.ts), applied to tracks 8..15) are unchanged;
  `src/main.ts` only wires the DOM events to the controller.

## Running the concurrency tests

The repository ships a dependency-free test suite built on Node's built-in test runner
(`node:test`). It uses a loader with manually controlled deferred promises (controllable-latency fake data),
recording fakes for the player/view, and an integration test that drives the real `OrganyaMusicPlayer` with a
fake `AudioContext`. It covers the three required scenarios — rapid consecutive switching, Stop during loading,
and selecting again after a load failure — plus cache-gate parity, stale-failure handling and Stop with no
pending load.

The tests run on Node.js 24 (native TypeScript type stripping; no `npm install` required for the tests
themselves):

```sh
npm test
# or, equivalently:
node --import ./test/register-ts-js-hook.mjs --test \
  test/musicSelectionController.test.mjs test/loadOrganyaSong.test.mjs
```

`npm test` runs the two suites below (the controller concurrency suite and the
loader pipeline suite) and exits non-zero if any check fails; add new
`*.test.mjs` files to the script's file list to include them.

The main concurrency suite can also be run on its own (it only imports modules with `import type`, so no
resolve hook is needed):

```sh
npm run test:controller
# or:
node --test test/musicSelectionController.test.mjs
```

The loader tests (`test/loadOrganyaSong.test.mjs`) exercise the real fetch/parse/correction pipeline with a fake
`fetch` and a hand-built minimal valid Org-01 binary, including non-ok HTTP responses, parse errors and the
percussion instrument remapping. The small `test/resolve-ts-js-hook.mjs` hook maps the project's TypeScript
`.js` import specifiers to the corresponding `.ts` sources for Node.

Type checking the `src/` tree (the same strict configuration used by `npm run build`):

```sh
npm install   # only needed for the TypeScript compiler / Vite
npm run typecheck
```

