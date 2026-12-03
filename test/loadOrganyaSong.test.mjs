/**
 * Tests for createOrganyaSongLoader — the real fetch -> parse -> percussion
 * correction pipeline used by main.ts. Uses a fake fetch and a hand-built
 * minimal valid Org-01 binary (16 tracks, zero notes) plus invalid bytes.
 *
 * This file imports the loader's runtime dependency graph
 * (loadOrganyaSong.ts -> readOrganyaSong.ts -> DataReader.ts), which uses the
 * TypeScript `.js` specifier convention; run it through the resolve hook:
 *
 *   node --import ./test/register-ts-js-hook.mjs --test test/loadOrganyaSong.test.mjs
 *
 * (or simply `npm test`, which runs the whole `test/` directory with the hook).
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { createOrganyaSongLoader } from "../src/music/loadOrganyaSong.ts"

/**
 * Builds a minimal Org-01 file that readOrganyaSong accepts:
 *   6-byte signature + song header (12 bytes) + 16 track headers (6 bytes
 *   each, noteCount = 0) = 114 bytes.
 */
function buildMinimalOrgBuffer({ signature = "Org-01", instrumentOffset = 0 } = {}) {
  const header = new ArrayBuffer(18)
  const headerView = new DataView(header)
  const signatureBytes = new TextEncoder().encode(signature)
  new Uint8Array(header, 0, 6).set(signatureBytes.subarray(0, 6))
  headerView.setUint16(6, 100, true) // stepDuration (ms)
  headerView.setUint8(8, 4) // beatsPerBar
  headerView.setUint8(9, 4) // stepsPerBeat
  headerView.setInt32(10, 0, true) // repeatStart
  headerView.setInt32(14, 16, true) // repeatEnd (> repeatStart)

  const trackBuffers = []
  for (let i = 0; i < 16; i++) {
    const track = new ArrayBuffer(6)
    const trackView = new DataView(track)
    trackView.setUint16(0, 1000, true) // frequencyShift (inside safe range)
    trackView.setUint8(2, instrumentOffset + i) // instrument
    trackView.setUint8(3, 0) // pipi
    trackView.setUint16(4, 0, true) // noteCount
    trackBuffers.push(track)
  }

  const totalLength = header.byteLength + trackBuffers.reduce((sum, buffer) => sum + buffer.byteLength, 0)
  const output = new Uint8Array(totalLength)
  output.set(new Uint8Array(header), 0)
  let offset = header.byteLength
  for (const track of trackBuffers) {
    output.set(new Uint8Array(track), offset)
    offset += track.byteLength
  }
  return output.buffer
}

function fakeResponse(init) {
  return async () => ({
    ok: init.ok,
    status: init.status ?? 200,
    statusText: init.statusText ?? "OK",
    arrayBuffer: async () => init.body,
  })
}

test("loader rejects when fetch returns a non-ok response", async () => {
  const loader = createOrganyaSongLoader({
    resolveUrl: key => `https://example.invalid/data/ORG/${key}`,
    fetchImpl: fakeResponse({ ok: false, status: 404, statusText: "Not Found", body: new ArrayBuffer(0) }),
    logger: () => {
      throw new Error("parser logger must not be invoked for a failed HTTP response")
    },
  })

  await assert.rejects(
    () => loader("MISSING"),
    /Failed to fetch Organya song "MISSING": HTTP 404 Not Found/,
  )
})

test("loader rejects when parsing throws (unsupported signature)", async () => {
  const invalidBuffer = buildMinimalOrgBuffer({ signature: "Org-09" })
  const loader = createOrganyaSongLoader({
    resolveUrl: key => key,
    fetchImpl: fakeResponse({ ok: true, status: 200, body: invalidBuffer }),
    logger: () => {},
  })

  await assert.rejects(() => loader("BAD"), /fileSignature|signature/i)
})

test("loader parses a valid song and applies the Cave Story percussion correction", async () => {
  const songBuffer = buildMinimalOrgBuffer()
  let requestedUrl
  const logCalls = []
  const loader = createOrganyaSongLoader({
    resolveUrl: key => `https://example.invalid/data/ORG/${key}`,
    fetchImpl: async url => {
      requestedUrl = url
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        arrayBuffer: async () => songBuffer,
      }
    },
    logger: (level, message) => logCalls.push({ level, message }),
  })

  const song = await loader("ACCESS")

  assert.equal(requestedUrl, "https://example.invalid/data/ORG/ACCESS")
  assert.equal(song.stepDuration, 100)
  assert.equal(song.beatsPerBar, 4)
  assert.equal(song.stepsPerBeat, 4)
  assert.equal(song.repeatStart, 0)
  assert.equal(song.repeatEnd, 16)
  assert.equal(song.tracks.length, 16)
  assert.deepEqual(logCalls, [], "valid fixture produces no parser warnings/errors")

  // Melody tracks (0..7) keep the instruments read from the file.
  for (let i = 0; i < 8; i++) {
    assert.equal(song.tracks[i].instrument, i)
  }

  // Percussion tracks (8..15) get the fixed Cave Story mapping instrument = i - 8.
  for (let i = 8; i < 16; i++) {
    assert.equal(song.tracks[i].instrument, i - 8)
  }
})

test("loader leaves melody instruments untouched when the file uses large instrument ids", async () => {
  // instrumentOffset shifts every track's parsed instrument; the correction must
  // only overwrite tracks 8..15, never the melody tracks.
  const songBuffer = buildMinimalOrgBuffer({ instrumentOffset: 10 })
  const loader = createOrganyaSongLoader({
    resolveUrl: key => key,
    fetchImpl: fakeResponse({ ok: true, body: songBuffer }),
    logger: () => {},
  })

  const song = await loader("WEIRD")

  for (let i = 0; i < 8; i++) {
    assert.equal(song.tracks[i].instrument, 10 + i)
  }
  for (let i = 8; i < 16; i++) {
    assert.equal(song.tracks[i].instrument, i - 8)
  }
})
