# Player session-state verification

The player keeps three choices for the whole watching session: the **quality ceiling**, the **subtitle language**
and the **audio language**. They have to survive an episode change, an audio-edition switch (which re-resolves and
re-attaches the stream), full screen and picture-in-picture — and an old stream's track indexes must never leak
into a new one.

Everything under `tests/` is local and offline (no AniList, no CDN, no decoded media):

| File | What it is |
|---|---|
| `player/state.test.mjs` | Unit checks for the rules in `js/player-state.js` (quality ceiling, track language resolution). Fast, no browser. |
| `media/fixtures.mjs` | Writes two HLS ladders to `tests/media/out` with deliberately different shapes. |
| `player/fake-hls.js` | An in-page hls.js stand-in that parses the fixture manifests; the player runs in the browser but decodes nothing. |
| `player/harness.html` | Mounts the real `watch.js` against the fixtures and the fake engine. |
| `player/e2e.mjs` | Drives the harness through every transition in a headless browser and asserts the choices. |

## Run it

```bash
# 1. Rules (Node only, a second)
node tests/player/state.test.mjs

# 2. Full player, headless browser. playwright-core is used if it is installed anywhere the script can find it.
node tests/player/e2e.mjs
```

`e2e.mjs` starts `server.mjs` on a free port itself, so nothing needs to be running first. If `playwright-core`
lives outside `node_modules`, point at it and at a Chromium build:

```bash
PW_CORE=/path/to/node_modules/playwright-core \
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chrome-headless-shell \
node tests/player/e2e.mjs
```

You can also inspect it by hand: `npm start`, then open
<http://localhost:5173/tests/player/harness.html> (add `#/watch/1?ep=2` for the other ladder). Open the panel with
the gear button; the localStorage key `yoru:player:v1` shows the saved `quality`, `subs` and `audio` values.
Add `?real=1` to load the pinned hls.js build from the CDN instead of the fake engine: manifest parsing, level
capping (`autoLevelCapping`) and track selection are then exercised for real, though the fixtures have no decodable
media, so the picture itself stays blank.

## What the fixtures make visible

`tests/media/out/` holds two ladders:

| | rungs | audio order | subtitle order |
|---|---|---|---|
| `s1` (ep 1) | 360, 720, 1080 | English, Japanese | English, Español |
| `s2` (ep 2+) | 240, 360, 480, 720, 1080 | Japanese, English | Español, English |

A session that restored choices **by index** would land on the wrong item after moving to `s2`: 720p is level 1 on
`s1` and level 3 on `s2`, and Español is subtitle 1 on `s1` but 0 on `s2`. The checks assert by *meaning*
(`qualityCap: 720`, `subsLabel: 'Español sidecar'`), so an index slip fails.

## What `e2e.mjs` asserts

1. Manual 720p sets a session ceiling (`autoLevelCapping` 720) without pinning hls.js (`manualLevel` stays −1, so
   a slow connection can still step down inside the cap).
2. Shrinking the window may lower the momentary cap but never raises it; growing it back returns to 720p.
3. The async decoder probe (Media Capabilities) does not lift the ceiling when it resolves.
4. Changing episode re-applies the ceiling **by height** and restores Español **by language** on the new ladder.
5. Switching the audio edition (a fresh stream resolution + re-attach) keeps the ceiling and subtitles, and moves
   audio to English.
6. Full screen keeps the ceiling; leaving it restores the screen rule without crossing the ceiling.
7. Picture-in-picture keeps the ceiling where the browser allows entering it.
8. A stream resolution that is held open and released **after** a newer episode has attached is discarded: the UI
   still shows the newer episode, its ladder and its tracks.
9. Choosing Auto clears the ceiling so quality follows the screen again.

The snapshot each check reads is `document.querySelector('.wp')._yoru.snapshot()` — a read-only view of the live
session state (`watch.js` builds it; playback never depends on it).
