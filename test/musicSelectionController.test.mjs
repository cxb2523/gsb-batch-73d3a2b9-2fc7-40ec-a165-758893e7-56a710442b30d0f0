/**
 * Concurrency tests for MusicSelectionController — the "select -> load -> apply
 * -> play/pause" chain of the sound-test music page.
 *
 * The fake loader returns manually controlled deferred promises, so every test
 * can interleave resolution order deterministically (controllable delay fake
 * data). The three required scenarios are:
 *
 *   1. rapid consecutive switching  -> only the last selection applies
 *   2. stop while loading            -> pending switch cancelled, position 0,
 *                                       late results never resume playback
 *   3. select again after failure    -> previous usable state is kept and the
 *                                       next valid selection still works
 *
 * Run:  npm test
 *    or:  node --test test/musicSelectionController.test.mjs
 *       (this file only imports modules whose imports are `import type`, so no
 *        TypeScript resolve hook is needed for it)
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { MusicSelectionController } from "../src/music/MusicSelectionController.ts"
import { OrganyaMusicPlayer } from "../src/organya/OrganyaMusicPlayer.ts"

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * A loader with controllable latency: every `loadSong(key)` call records a
 * handle whose promise the test resolves/rejects whenever it wants, including
 * long after a newer selection or a Stop.
 */
function createControlledLoader() {
  const calls = []
  const handles = []
  let sequence = 0

  function loadSong(key) {
    calls.push(key)
    const handle = { id: ++sequence, key, ...createDeferred() }
    handles.push(handle)
    return handle.promise
  }

  return {
    calls,
    handles,
    loadSong,
    /** Let all already-queued promise reactions / microtasks run. */
    async flush(ticks = 10) {
      for (let i = 0; i < ticks; i++) {
        await new Promise(resolve => setImmediate(resolve))
      }
    },
  }
}

/** Minimal object satisfying the OrganyaSong shape used by the controller. */
function fakeSong(key) {
  return {
    __key: key,
    stepDuration: 100, // 100 ms per step
    stepsPerBeat: 4,
    beatsPerBar: 4,
    repeatStart: 0,
    repeatEnd: 16,
    tracks: [],
  }
}

/** Recording stand-in for OrganyaMusicPlayer's transport surface. */
class RecordingPlayer {
  constructor() {
    this._song = undefined
    this.state = "paused"
    this._position = 0
    this.events = []
  }

  get song() {
    return this._song
  }

  set song(song) {
    this.events.push({ kind: "setSong", key: song?.__key ?? null })
    this._song = song
  }

  get position() {
    return this._position
  }

  set position(value) {
    this.events.push({ kind: "setPosition", value })
    this._position = value
  }

  play() {
    this.events.push({ kind: "play" })
    this.state = "playing"
  }

  pause() {
    this.events.push({ kind: "pause" })
    this.state = "paused"
  }
}

/** Recording stand-in for the DOM view (select + status area). */
class RecordingView {
  constructor() {
    this.selectedKey = null
    this.selectedKeys = []
    this.notices = []
    this.noticeClears = 0
  }

  setSelectedKey(key) {
    this.selectedKey = key
    this.selectedKeys.push(key)
  }

  showNotice(message) {
    this.notices.push(message)
  }

  clearNotice() {
    this.noticeClears++
  }

  lastNotice() {
    return this.notices.at(-1) ?? null
  }
}

/** Minimal fake AudioContext implementing just what OrganyaMusicPlayer uses. */
function createFakeAudioContext() {
  const audioParam = () => ({
    value: 1,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    cancelScheduledValues() {},
  })
  const audioNode = () => ({
    connect() {
      return this
    },
    disconnect() {},
    gain: audioParam(),
  })
  return {
    currentTime: 0,
    destination: {},
    createGain: () => audioNode(),
    createChannelMerger: () => ({
      connect() {
        return this
      },
      disconnect() {},
    }),
  }
}

// ---------------------------------------------------------------------------
// Scenario 1: rapid consecutive switching
// ---------------------------------------------------------------------------

test("scenario 1: rapid switches — only the last selection's result writes the player", async () => {
  const source = createControlledLoader()
  const player = new RecordingPlayer()
  const view = new RecordingView()
  const cache = new Map()
  const errors = []
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
    cache,
    logError: (message, error) => errors.push({ message, error }),
  })

  // Three quick selections before any network result returns.
  controller.select("A")
  controller.select("B")
  controller.select("C")

  assert.deepEqual(source.calls, ["A", "B", "C"], "each selection starts its own load intent")
  assert.equal(controller.isLoading, true)

  const songA = fakeSong("A")
  const songB = fakeSong("B")
  const songC = fakeSong("C")

  // Resolve out of order: the middle request (B) returns first.
  source.handles[1].resolve(songB)
  await source.flush()

  // B is already superseded by C: no player/viewport mutation at all.
  assert.equal(player.song, undefined)
  assert.deepEqual(player.events, [])
  assert.equal(view.selectedKey, null)

  // The latest selection C resolves and is applied.
  source.handles[2].resolve(songC)
  await source.flush()

  assert.equal(player.song, songC)
  assert.equal(player.state, "paused")
  assert.equal(controller.committedKey, "C")
  assert.equal(view.selectedKey, "C")
  assert.deepEqual(
    player.events.filter(event => event.kind === "setSong").map(event => event.key),
    ["C"],
  )

  // The old requests A (and the already-resolved B) return late.
  source.handles[0].resolve(songA)
  await source.flush()

  // The player and dropdown stay on C; no transport call is made by selection.
  assert.equal(player.song, songC)
  assert.equal(controller.committedKey, "C")
  assert.equal(view.selectedKey, "C")
  assert.deepEqual(
    player.events.map(event => event.kind),
    ["setSong"],
  )

  // Successfully parsed stale songs are still cached for later selections.
  assert.equal(cache.get("A"), songA)
  assert.equal(cache.get("B"), songB)
  assert.equal(cache.get("C"), songC)
  assert.equal(errors.length, 0)
})

test("cache hits and misses share the latest-selection gate and cached songs are reused", async () => {
  const source = createControlledLoader()
  const player = new RecordingPlayer()
  const view = new RecordingView()
  const songA = fakeSong("A")
  const cache = new Map([["A", songA]])
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
    cache,
  })

  // Start a network load for B, then immediately re-select cached A.
  controller.select("B")
  const handleB = source.handles.at(-1)
  controller.select("A") // cache hit: settles synchronously through the same gate

  assert.equal(player.song, songA, "cached A applies as the latest intent")
  assert.equal(view.selectedKey, "A")
  assert.equal(source.calls.includes("A"), false, "cache hit does not call the loader")

  // B's network result arrives after A became the latest selection.
  const songB = fakeSong("B")
  handleB.resolve(songB)
  await source.flush()

  assert.equal(player.song, songA, "cache-miss result for superseded B is discarded")
  assert.deepEqual(
    player.events.filter(event => event.kind === "setSong").map(event => event.key),
    ["A"],
  )
  assert.equal(cache.get("B"), songB, "superseded but successfully parsed B is cached")

  // Re-selecting B now serves the cache: no second loader call, and it applies.
  controller.select("B")
  assert.equal(player.song, songB)
  assert.equal(source.calls.filter(key => key === "B").length, 1)
  assert.equal(controller.committedKey, "B")
})

// ---------------------------------------------------------------------------
// Scenario 2: stop during loading
// ---------------------------------------------------------------------------

test("scenario 2: Stop during loading cancels the switch, zeroes progress, and late results never resume", async () => {
  const source = createControlledLoader()
  const player = new RecordingPlayer()
  const view = new RecordingView()
  const cache = new Map()
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
    cache,
  })

  // Establish a committed, playing track A.
  const songA = fakeSong("A")
  controller.select("A")
  source.handles[0].resolve(songA)
  await source.flush()
  assert.equal(player.song, songA)

  controller.togglePlayPause("A") // Play/Pause on the committed key -> play
  assert.equal(player.state, "playing")

  // User picks B while A is playing; B's response is delayed.
  controller.select("B")
  const handleB = source.handles.at(-1)
  assert.equal(controller.isLoading, true)

  const eventCountAtStop = player.events.length
  controller.stop()

  // Stop acted immediately on the transport and rolled the dropdown back to A.
  assert.equal(player.state, "paused")
  assert.equal(player.position, 0)
  assert.deepEqual(
    player.events.slice(eventCountAtStop),
    [
      { kind: "pause" },
      { kind: "setPosition", value: 0 },
    ],
  )
  assert.equal(view.selectedKey, "A")
  assert.match(view.lastNotice() ?? "", /cancelled loading "B"/i)
  assert.equal(controller.committedKey, "A")
  assert.equal(controller.isLoading, false)

  // B's late result finally returns.
  const songB = fakeSong("B")
  handleB.resolve(songB)
  await source.flush()

  // It must be dropped: song/state/position untouched and no new player events.
  assert.equal(player.song, songA)
  assert.equal(player.state, "paused")
  assert.equal(player.position, 0)
  assert.equal(player.events.length, eventCountAtStop + 2)
  assert.equal(view.selectedKey, "A")
  assert.equal(cache.get("B"), songB, "late successful parse is still cached")

  // The player is usable again: Play resumes the committed A.
  controller.togglePlayPause("A")
  assert.equal(player.state, "playing")
  assert.ok(player.events.some(event => event.kind === "play"))

  // And a fresh selection after stop works normally.
  controller.select("C")
  const handleC = source.handles.at(-1)
  const songC = fakeSong("C")
  handleC.resolve(songC)
  await source.flush()
  assert.equal(player.song, songC)
  assert.equal(view.selectedKey, "C")
})

test("Stop with no pending load just pauses and zeroes the committed track", () => {
  const player = new RecordingPlayer()
  const view = new RecordingView()
  const songA = fakeSong("A")
  const cache = new Map([["A", songA]])
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: async () => {
      throw new Error("loader should not be used for a cached selection")
    },
    view,
    cache,
  })

  controller.select("A") // cache hit applies synchronously
  assert.equal(player.song, songA)

  controller.togglePlayPause("A")
  assert.equal(player.state, "playing")

  controller.stop()

  assert.equal(player.state, "paused")
  assert.equal(player.position, 0)
  assert.equal(player.song, songA)
  assert.equal(view.selectedKey, "A")
  assert.match(view.lastNotice() ?? "", /^Stopped\./)
})

// ---------------------------------------------------------------------------
// Scenario 3: failure then continue selecting
// ---------------------------------------------------------------------------

test("scenario 3: load failure (non-ok / parse error) keeps the previous state and later selection works", async () => {
  const source = createControlledLoader()
  const player = new RecordingPlayer()
  const view = new RecordingView()
  const errors = []
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
    logError: (message, error) => errors.push({ message, error }),
  })

  // Commit a usable track A first.
  const songA = fakeSong("A")
  controller.select("A")
  source.handles[0].resolve(songA)
  await source.flush()
  assert.equal(player.song, songA)

  // A fetch-level failure (the real loader rejects on `response.ok === false`).
  controller.select("BAD_HTTP")
  const badHttpHandle = source.handles.at(-1)
  const httpError = new Error('Failed to fetch Organya song "BAD_HTTP": HTTP 500 Internal Server Error')
  badHttpHandle.reject(httpError)
  await source.flush()

  assert.equal(player.song, songA, "player keeps the previous song")
  assert.equal(player.state, "paused")
  assert.deepEqual(
    player.events.filter(event => event.kind === "setSong").map(event => event.key),
    ["A"],
  )
  assert.equal(view.selectedKey, "A", "dropdown rolls back to the committed key")
  assert.match(view.lastNotice() ?? "", /Failed to load "BAD_HTTP"/)
  assert.equal(errors.at(-1)?.error, httpError)
  assert.equal(controller.committedKey, "A")

  // A parse failure (readOrganyaSong threw).
  controller.select("BAD_PARSE")
  const badParseHandle = source.handles.at(-1)
  const parseError = new Error("Could not read Organya song: Unknown or unsupported file signature.")
  badParseHandle.reject(parseError)
  await source.flush()

  assert.equal(player.song, songA)
  assert.equal(view.selectedKey, "A")
  assert.match(view.lastNotice() ?? "", /Failed to load "BAD_PARSE"/)
  assert.equal(errors.at(-1)?.error, parseError)

  // Recover: selecting a valid track applies normally and clears the notice.
  const clearsBefore = view.noticeClears
  controller.select("B")
  const goodHandle = source.handles.at(-1)
  const songB = fakeSong("B")
  goodHandle.resolve(songB)
  await source.flush()

  assert.equal(player.song, songB)
  assert.equal(controller.committedKey, "B")
  assert.equal(view.selectedKey, "B")
  assert.ok(view.noticeClears > clearsBefore)
})

test("a late failure for a superseded intent is ignored and does not roll back the newer selection", async () => {
  const source = createControlledLoader()
  const player = new RecordingPlayer()
  const view = new RecordingView()
  const errors = []
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
    logError: (message, error) => errors.push({ message, error }),
  })

  controller.select("BAD")
  const badHandle = source.handles.at(-1)
  controller.select("GOOD")
  const goodHandle = source.handles.at(-1)

  const songGood = fakeSong("GOOD")
  goodHandle.resolve(songGood)
  await source.flush()
  assert.equal(player.song, songGood)
  assert.equal(view.selectedKey, "GOOD")

  // The old request fails only now.
  badHandle.reject(new Error("late network failure"))
  await source.flush()

  assert.equal(player.song, songGood)
  assert.equal(view.selectedKey, "GOOD", "no rollback to the stale key")
  assert.equal(controller.committedKey, "GOOD")
  assert.equal(view.notices.length, 0, "stale failure must not show a status notice")
  assert.equal(errors.length, 1, "it is still logged to console diagnostics")
})

// ---------------------------------------------------------------------------
// Integration with the real OrganyaMusicPlayer (fake AudioContext)
// ---------------------------------------------------------------------------

test("integration: rapid switch commits only the latest song into the real OrganyaMusicPlayer", async () => {
  const player = new OrganyaMusicPlayer(createFakeAudioContext(), new ArrayBuffer(0), [])
  const source = createControlledLoader()
  const view = new RecordingView()
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
  })

  controller.select("A")
  controller.select("B")

  const songA = fakeSong("A")
  const songB = fakeSong("B")

  // Latest B resolves first and is applied to the real player.
  source.handles[1].resolve(songB)
  await source.flush()
  assert.equal(player.song, songB)
  assert.equal(player.state, "paused", "applying while paused keeps the player paused")

  // Old A resolves late and must not replace B.
  source.handles[0].resolve(songA)
  await source.flush()
  assert.equal(player.song, songB)
  assert.equal(player.state, "paused")

  player.pause() // idempotent cleanup (no scheduler interval was started)
})

test("integration: first Play/Pause click before the initial load settles still ends playing the selected song", async () => {
  // Mirrors the page's first interaction: the Play/Pause submit handler calls
  // togglePlayPause(defaultKey), which starts the selection intent and toggles
  // the still-empty player. OrganyaMusicPlayer.play() with no song flips its
  // state to "playing"; the song setter preserves that entry state and starts
  // the scheduler once the song arrives.
  const player = new OrganyaMusicPlayer(createFakeAudioContext(), new ArrayBuffer(0), [])
  const source = createControlledLoader()
  const view = new RecordingView()
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
  })

  controller.togglePlayPause("ACCESS") // no prior change event / committed song
  assert.equal(controller.committedKey, undefined)
  assert.equal(player.song, undefined)
  assert.equal(player.state, "playing", "toggle on an empty player marks transport as playing")

  const songA = fakeSong("ACCESS")
  source.handles[0].resolve(songA)
  await source.flush()

  assert.equal(player.song, songA)
  assert.equal(controller.committedKey, "ACCESS")
  assert.equal(player.state, "playing", "the late-applied song resumes playback via the setter semantics")
  assert.equal(view.selectedKey, "ACCESS")

  player.pause() // clear the scheduler interval
})

test("Stop during the very first load (no committed track yet) cancels it and leaves the player empty", async () => {
  const source = createControlledLoader()
  const player = new RecordingPlayer()
  const view = new RecordingView()
  const cache = new Map()
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
    cache,
  })

  controller.select("ACCESS")
  const handle = source.handles[0]
  assert.equal(controller.isLoading, true)

  controller.stop()

  assert.deepEqual(player.events, [{ kind: "pause" }, { kind: "setPosition", value: 0 }])
  assert.equal(player.state, "paused")
  assert.equal(player.position, 0)
  assert.equal(view.selectedKey, null, "no committed key to roll the dropdown back to")
  assert.match(view.lastNotice() ?? "", /cancelled loading "ACCESS"/i)
  assert.equal(controller.committedKey, undefined)
  assert.equal(controller.isLoading, false)

  handle.resolve(fakeSong("ACCESS"))
  await source.flush()

  assert.equal(player.song, undefined, "late first-load result is discarded")
  assert.equal(player.events.length, 2)
  assert.equal(cache.size, 1, "the parsed song is still cached")
})

test("integration: Stop during load with the real player zeroes position and a late result cannot resume", async () => {
  const player = new OrganyaMusicPlayer(createFakeAudioContext(), new ArrayBuffer(0), [])
  const source = createControlledLoader()
  const view = new RecordingView()
  const controller = new MusicSelectionController({
    player: () => player,
    loadSong: source.loadSong,
    view,
  })

  const songA = fakeSong("A")
  controller.select("A")
  source.handles[0].resolve(songA)
  await source.flush()
  assert.equal(player.song, songA)

  // Spy on the transport methods (the coordinator and the song setter use them).
  const transportCalls = []
  const originalPlay = player.play.bind(player)
  const originalPause = player.pause.bind(player)
  player.play = () => {
    transportCalls.push("play")
    return originalPlay()
  }
  player.pause = () => {
    transportCalls.push("pause")
    return originalPause()
  }

  player.play() // A is now "playing" and its scheduler interval is running
  assert.equal(player.state, "playing")

  controller.select("B")
  const handleB = source.handles.at(-1)

  controller.stop()

  assert.deepEqual(transportCalls, ["play", "pause"])
  assert.equal(player.state, "paused")
  assert.equal(player.position, 0, "position readout is reset to zero")
  assert.equal(player.song, songA, "the pending B was never assigned")
  assert.equal(view.selectedKey, "A")

  // The cancelled B result arrives late.
  const songB = fakeSong("B")
  handleB.resolve(songB)
  await source.flush()

  assert.equal(player.song, songA)
  assert.equal(player.state, "paused", "late load must not pull the player back to playing")
  assert.equal(player.position, 0)
  assert.deepEqual(transportCalls, ["play", "pause"], "no resume call was triggered by the late result")

  player.pause() // clear the scheduler interval defensively
})