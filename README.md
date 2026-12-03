A simple app to output a pocket operator sync signal.

* Dev: `make watch`
* Build: `make`
* iOS: `cd native && make ios-start`
* Android: `cd native && make android-install`

## Audio-chain verification

The playback lifecycle (coalesced slider rebuilds, single-source swaps,
stop/poll gating, context close/recreate and rapid play/stop races) has a
dependency-free end-to-end check that drives the built app in Chrome with an
instrumented mock `AudioContext`:

```sh
npm run build          # shadow-cljs compile app (or: npx shadow-cljs compile app)
node test/verify-audio-chain.mjs
```

See `test/README.md` for the full list of asserted invariants (A1–A6).
While the app is running, `window.PocketSyncDebug.snapshot()` in the browser
console reports the live playback/session/stats state.
