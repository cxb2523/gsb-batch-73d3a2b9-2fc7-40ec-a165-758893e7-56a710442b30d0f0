# Verification — deleting a galaxy

The delete path is covered by two suites:

| Suite | Command | Needs |
| --- | --- | --- |
| `tests/delete-sequence.test.mjs` | `node tests/delete-sequence.test.mjs` | Node >= 20, no npm install |
| `tests/browser-smoke.html` | any static server, then open `http://localhost:8000/tests/browser-smoke.html` | a browser, real `libraries/tone.js` |

## Offline suite (deterministic, no audio device)

`tests/delete-sequence.test.mjs` loads the real app modules against
`tests/fake-tone.mjs` (a virtual Tone.Transport with ticks, repeat events,
bpm and time signature) and `tests/fake-dom.mjs` (a tiny DOM), so the whole
`Controller → Metronome → DrumGrid → DrumSequence → DrumUniverse → Ball →
SoundModule` chain runs headless.

```
node tests/delete-sequence.test.mjs
```

Covered cases:

1. **Deleting while playing** — the selected galaxy is removed; the metronome
   keeps `playing === true`, the transport keeps running, the shared signature
   and per-galaxy multipliers are recomputed from the survivors, one repeat
   event exists per survivor, the state list is rebuilt, the current index,
   row counter and renderer row agree, and stepping continues on the
   survivors while the deleted galaxy is never stepped again.
   It also asserts every audio node of the deleted galaxy is `disposed` and
   disconnected from `Tone.Master` and the shared delay/reverb bus, and that
   calling `triggerNote()` on its (now disposed) modules no longer records a
   note.
2. **Deleting while stopped** — deletion succeeds, the transport stays stopped,
   nothing re-fires, the signature becomes the survivor's own signature, and
   the index clamps to the remaining galaxy.
3. **Only one galaxy left** — the delete menu entry is hidden, deletion is
   refused (returns `false`) and nothing is disposed.
4. **Deleting a non-last galaxy** — deleting an earlier galaxy keeps the
   selected one without an out-of-range index, and up/down arrows reach every
   remaining galaxy.
5. **Shrinking a signature** — trimming systems by lowering the numerator
   disposes their audio instead of leaking it.

## Browser smoke test with the real Tone.js

`tests/browser-smoke.html` imports the real modules with `libraries/tone.js`
and runs the same delete-during-playback scenario, asserting that Tone's real
`dispose()` succeeds for every node of the deleted galaxy and that the
rescheduled transport keeps running. Open the page in a browser; the title
becomes `SMOKE-OK` and the JSON result is printed into `#result`.

Headless variant used during development:

```
chrome --headless=new --autoplay-policy=no-user-gesture-required \
       --virtual-time-budget=30000 --dump-dom \
       http://127.0.0.1:8000/tests/browser-smoke.html
```

(The sample buffers cannot be decoded in a headless run without an audio
device; the smoke test detects that and reports it as a note rather than a
failure. This does not affect the delete verification.)

## How to observe that a deleted galaxy stops sounding

Offline:

- `tests/delete-sequence.test.mjs` prints and asserts, for the deleted
  galaxy, that every `SoundModule.disposed === true`, its `module`,
  `gainNode`, `channelNode`, `delaySendGain`, `reverbSendGain` are `null`,
  and that the captured Tone nodes have `_connections.length === 0`
  (i.e. detached from the master output and the shared FX bus). A manual
  `triggerNote()` on them adds no note to the captured sampler's history,
  while the surviving galaxies' note counters keep growing across further
  transport ticks.
- The fake transport records which `DrumSequence` objects receive `next()`;
  after deletion only the survivors appear in that list.

In the app:

- Play a multi-galaxy universe, then delete one galaxy. The deleted galaxy's
  systems disappear from the row counter; its audio nodes are disposed, so
  even a collision that was in flight cannot re-trigger it, and the shared
  delay/reverb bus no longer receives its sends. Survivors keep stepping.
- Load the galaxy, set each galaxy to a distinct sample (e.g. Kick vs Snare),
  start playback and delete the one whose sample you can identify by ear: its
  sample stops immediately while the others continue on the next beat.
