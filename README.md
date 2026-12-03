# TR-101

[![demo](static/demo.jpg)](https://tr101.vercel.app)

#### A Drum machine. Made with [Vue](https://vuejs.org) and the [WebAudio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API).

## Live Demo

See the [live demo here](https://tr101.vercel.app)

## Local Setup

```bash
npm install
# Start development version of app locally
npm start
# Build optimized production version of the app
npm run build
```

## Timing engine

Play/pause and the tempo knob share a single `StepClock`
(`src/audio/StepClock.js`) built on the WebAudio clock with the classic
look-ahead scheduler:

- Exactly one `requestAnimationFrame` loop exists per `Machine` instance;
  play/pause and tempo changes never create another loop, and the loop is
  cancelled (with all scheduled voices and document listeners released) on
  unmount.
- Pause locks the audible step; resume continues from the next step instead
  of resetting to step 0. Voices already queued inside the look-ahead window
  are cancelled (their audio graph is disconnected) on pause.
- A tempo change re-anchors the grid on the currently audible step with the
  new step duration, so the step index stays continuous and old-interval
  pending voices are cancelled before the new grid starts.

## Testing

```bash
# Lint + production build + deterministic clock unit tests (node:test, no browser)
npm test

# Clock state-machine unit tests only
npm run test:unit

# Browser acceptance suite (Playwright + playwright-core). It starts the Vite
# dev server itself and auto-discovers a cached Playwright Chromium or an
# installed Chrome/Edge. Covers pause/resume position memory (A1/A2), tempo
# continuity + old-voice cancellation (A3/A4), repeated toggles keeping one
# scheduler loop (A5), unmount cleanup (A6) and preset/mute/random/clear
# regressions (A7).
npm run test:e2e
```

Environment overrides for the E2E suite: `TR101_URL` (use an already-running
server instead of starting Vite), `TR101_BROWSER` (absolute path to a
Chromium/Chrome/Edge executable), `TR101_HEADLESS=0` (show the browser).

The app also exposes a small inspection/control surface at
`window.__TR101__` (state snapshot, the live `StepClock`, the scheduled-note
log and test helpers) used by the browser suite.

## Planned Additions

- [x] Make tempo changes and pauses/plays restart from the same place (shared `StepClock` with a persistent step position and re-anchoring)
- [ ] Mobile support (touch interface for knobs)
- [ ] Accent / velocity editing
- [ ] Audio to keep running in the background (even when `requstAnimationFrame` isn't being called)
- [ ] Different waveforms
- [ ] Master volume
- [ ] Filters (HP/LP)
- [ ] Keyboard shortcuts
- [ ] Shareable presets
- [ ] Effects (distortion, delay, reverb)
- [ ] Sampler capabilities

## Support

If you love this project, please either:

- Make a one time donation on [PayPal](https://paypal.me/amilajack)
- Support me on [Patreon](https://www.patreon.com/amilajack)

<p>
  <a href="https://www.patreon.com/amilajack">
    <img src="https://c5.patreon.com/external/logo/become_a_patron_button@2x.png" width="160">
  </a>
</p>

## Related

- **[awesome-audio-resources](https://github.com/amilajack/awesome-audio-resources)**: A list of resources and projects to help learn about audio on the web
