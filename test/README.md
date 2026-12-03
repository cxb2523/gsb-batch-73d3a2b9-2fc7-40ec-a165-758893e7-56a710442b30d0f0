# PocketSync audio-chain verification

`verify-audio-chain.mjs` is a dependency-free end-to-end check for the
playback lifecycle fixes in `src/poq/main.cljs`.

It:

1. builds the app first (`npm run build` / `shadow-cljs compile app`);
2. serves `public/` over a local static server;
3. launches the installed Chrome/Edge with the DevTools Protocol;
4. injects an instrumented mock `AudioContext` (records contexts, sources,
   `start`/`stop` and `close` calls, advances `currentTime`);
5. drives the real UI (`#play`, the BPM/swing range inputs) and asserts the
   A1–A6 invariants from the task:
   - parameter change while playing swaps in exactly one new source and
     stops/releases the old one;
   - a burst of slider events coalesces into one trailing rebuild, and the
     release/final value is applied immediately;
   - after stop the position poll clears `playback-position` and never
     updates it again;
   - rapid play/stop clicks throw nothing and leave zero live sources;
   - the AudioContext is created once per play session, closed on stop and
     recreated on replay;
   - BPM stays within 60–240 and swing within 0–75 and both survive reload
     via the existing `pocketsync-settings` localStorage key.

Run:

```sh
npm run build          # or: npx shadow-cljs compile app
node test/verify-audio-chain.mjs
# optional: CHROME_BIN=/path/to/chrome.exe node test/verify-audio-chain.mjs
# optional: KEEP_PROFILE=1 node test/verify-audio-chain.mjs
```

The script exits non-zero if any check fails. It only uses Node built-ins
(Node >= 18) and a local Chrome/Edge binary.

Troubleshooting: if Chrome prints
`DevTools remote debugging requires a non-default data directory` and the
CDP endpoint never comes up, the shell launching Node is likely running in a
restricted sandbox (the Chrome process cannot resolve Windows known-folder
paths). Run the command from a normal terminal, or from the agent shell with
sandbox disabled. Set `CHROME_BIN` to any Chromium-compatible browser if the
default Chrome/Edge paths do not exist.
