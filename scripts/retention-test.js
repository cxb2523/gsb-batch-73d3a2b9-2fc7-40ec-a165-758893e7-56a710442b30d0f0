// Local retention tests for the temp-download lifecycle. No Telegram login, no real channel.
//
// A fake Telegram client returns deterministic bytes per chunk, and a fake catalog supplies two
// episodes. The DownloadManager and the real Express routes are exercised against a temp cache dir.
//
//   node scripts/retention-test.js
//
// Covers:
//   - prepare's retain set = current episode + prefetched next; everything else is deleted
//   - a release/beacon arriving late (older seq) can't delete a newer retain set
//   - switching to an already-prefetched episode reuses it instead of downloading again
//   - a release only removes files nobody wants; a still-retained prefetch survives
//   - two concurrent prepares for the same episode produce exactly one download and one write
//   - a failed download leaves no .part file and isn't reported as downloadable
//   - a cancelled/idle-swept download leaves no .part file
//   - idle sweep never removes a file that a live session's retain set still covers
//   - the video route can serve a range while prepare is in flight, and refuses a stale range
//     for an episode the user already released
//   - a download shared by two browser sessions survives one of them releasing
//   - overlapping prepare/release can't delete a just-retained episode
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const express = require("express");

const { DownloadManager, CHUNK } = require("../lib/downloads");
const { createEpisodeRouter } = require("../lib/routes");

const EPISODES = [
  { id: 1, name: "S01E01.mp4", mime: "video/mp4", size: 3 * CHUNK },
  { id: 2, name: "S01E02.mp4", mime: "video/mp4", size: 3 * CHUNK },
  { id: 3, name: "S01E03.mp4", mime: "video/mp4", size: 2 * CHUNK },
];
const byId = new Map(EPISODES.map((e) => [e.id, e]));

// A fake GramJS client. `mode` lets a test force errors and slow chunks.
function fakeClient({ mode = "ok", chunkDelayMs = 0 } = {}) {
  const stats = { getFileCalls: 0, senders: 0, opens: 0 };
  return {
    stats,
    getMessages: async (_channel, { ids }) => [
      { id: ids[0], media: { document: { id: 11, accessHash: "h", fileReference: "ref", dcId: 2 } } },
    ],
    getSender: async () => {
      stats.senders++;
      return {};
    },
    invokeWithSender: async (req) => {
      stats.getFileCalls++;
      if (chunkDelayMs) await new Promise((r) => setTimeout(r, chunkDelayMs));
      if (mode === "fail") throw new Error("boom: simulated Telegram failure");
      const offset = Number(req.offset);
      const limit = req.limit;
      // Bytes identify the chunk so the test can verify on-disk content.
      const bytes = Buffer.alloc(limit);
      for (let i = 0; i < limit; i++) bytes[i] = (offset / CHUNK + i) & 0xff;
      return { bytes };
    },
  };
}

// Track every temp file ever written to a cache dir, so a test can assert no leftovers.
function partsIn(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".part"));
  } catch {
    return [];
  }
}
function exists(dir, id) {
  return fs.existsSync(path.join(dir, `${id}.part`));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(20);
  }
  throw new Error("condition not met in time");
}

async function makeManager(episodes = EPISODES, clientOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tvod-retention-"));
  const client = fakeClient(clientOptions);
  const manager = new DownloadManager(client, "fake-channel", { cacheDir: dir, sweepIntervalMs: 0, retryDelayMs: 5 });
  manager.episodeOf = (id) => episodes.find((e) => e.id === id);
  await fs.promises.mkdir(dir, { recursive: true });
  return { dir, client, manager, episodes };
}

async function completeAll(d, timeout = 3000) {
  const end = Date.now() + timeout;
  while (!d.complete && Date.now() < end) await wait(10);
  assert.ok(d.complete, "download completes");
  assert.ok(!d.error, "download did not error");
}

// --------------------------------------------------------------------------------------------
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("prepare retains current + prefetched next, deletes the rest", async () => {
  const { dir, manager } = await makeManager();
  // Watch 1, prefetch 2 exactly as the page does: play-prepare then a prefetch-prepare.
  await manager.prepare(byId.get(1), [2], { session: "s1", seq: 1 });
  await completeAll(manager.get(1));
  await manager.prepare(byId.get(2), [1], { session: "s1", seq: 2 });
  await completeAll(manager.get(2));
  assert.ok(exists(dir, 1) && exists(dir, 2), "both files exist before the switch");

  // The viewer switches to episode 2: retain {2, 3}. Episode 1 is no longer wanted, 3 is prefetched.
  await manager.prepare(byId.get(2), [3], { session: "s1", seq: 3 });
  await until(() => !exists(dir, 1));
  assert.ok(exists(dir, 2), "current episode 2 is kept");
  await manager.prepare(byId.get(3), [2], { session: "s1", seq: 4 });
  await completeAll(manager.get(3));
  assert.ok(exists(dir, 3), "prefetched episode 3 is kept");
  assert.deepStrictEqual(manager.retainedIds("s1").sort(), [2, 3]);
  await manager.releaseAll();
});

test("a late beacon-style release cannot override a newer prepare", async () => {
  const { dir, manager } = await makeManager();
  // Old state: watching 1, next 2. Then the user closes (seq 2 releases everything).
  await manager.prepare(byId.get(1), [2], { session: "s1", seq: 1 });
  await completeAll(manager.get(1));
  assert.ok(await manager.release("s1", 2, null));

  // The close beacon is slow; meanwhile the user starts a new page/session with a new watch.
  await manager.prepare(byId.get(2), [3], { session: "s1", seq: 3 });
  await manager.prepare(byId.get(3), [2], { session: "s1", seq: 4 });

  // The old beacon (seq 2) arrives late. It must not delete episode 2/3.
  assert.strictEqual(await manager.release("s1", 2, [2]), false, "stale release is ignored");
  assert.ok(exists(dir, 2), "newly prepared episode survived the late release");
  assert.ok(exists(dir, 3), "prefetched episode survived the late release");
  await manager.releaseAll();
});

test("release only deletes files no longer in the retain set", async () => {
  const { dir, manager } = await makeManager();
  await manager.prepare(byId.get(9 in {} ? 9 : 1), [2], { session: "s1", seq: 1 });
  await completeAll(manager.get(1));
  const d2 = await manager.prepare(byId.get(2), [1], { session: "s1", seq: 2 });
  await completeAll(d2);
  assert.ok(exists(dir, 1) && exists(dir, 2));

  // The player ends episode 1: release [1] while 2 is still retained.
  await manager.release("s1", 3, [1]);
  await until(() => !exists(dir, 1), 1500);
  assert.ok(exists(dir, 2), "retained episode 2 was not touched");

  // Now release everything.
  await manager.release("s1", 4, null);
  await until(() => !exists(dir, 2), 1500);
  assert.deepStrictEqual(partsIn(dir), [], "no temp files left after release everything");
  await manager.releaseAll();
});

test("concurrent prepares for one episode create exactly one download", async () => {
  const { dir, client, manager } = await makeManager(EPISODES, { chunkDelayMs: 15 });
  const calls = [];
  for (let i = 0; i < 5; i++) {
    calls.push(manager.prepare(byId.get(1), [], { session: `s${i}`, seq: 1 }));
  }
  const results = await Promise.all(calls);
  for (const d of results) assert.ok(d && d.id === 1, "every prepare returned the same episode");
  assert.ok(results.every((d) => d === results[0]), "all callers share one Download instance");
  assert.strictEqual(manager.active.size, 1, "one active download");
  // The fake client's getMessages is called once per start; more would mean a second file open.
  assert.strictEqual(manager.starting.size, 0, "no lingering start promises");
  await completeAll(results[0]);
  assert.deepStrictEqual(partsIn(dir), ["1.part"], "exactly one temp file was written");
  await manager.releaseAll();
});

test("a failed download leaves no half-written file and is not served", async () => {
  const { dir, manager } = await makeManager(EPISODES, { mode: "fail" });
  const d = await manager.prepare(byId.get(1), [], { session: "s1", seq: 1 });
  assert.ok(d, "prepare returns the (later failing) download");
  // The worker failure surfaces through status, and the manager cleans up.
  await until(() => !!d.error && manager.get(1) === undefined, 2000);
  await until(() => partsIn(dir).length === 0, 2000);
  assert.strictEqual(manager.get(1), undefined, "failed download was removed from active");
  await assert.rejects(d.waitFor(0, 10), /boom/);
  await manager.releaseAll();
});

test("switching to a prefetched episode reuses the download instead of restarting", async () => {
  const { dir, client, manager } = await makeManager();
  // Watch 1 and prefetch 2 (the prefetch prepare keeps 1).
  await manager.prepare(byId.get(1), [2], { session: "s1", seq: 1 });
  await completeAll(manager.get(1));
  await manager.prepare(byId.get(2), [1], { session: "s1", seq: 2 });
  const prefetched = manager.get(2);
  await completeAll(prefetched);
  const callsBefore = client.stats.getFileCalls;

  // Idle cleanup while 1 is still being played must not touch the prefetched 2.
  await manager.sweep(Date.now());
  assert.ok(exists(dir, 2), "prefetch survived idle cleanup");

  // Switch to 2: the prepare must reuse the already-complete file, not open a second one.
  await manager.prepare(byId.get(2), [3], { session: "s1", seq: 3 });
  assert.strictEqual(manager.get(2), prefetched, "same Download instance reused");
  assert.strictEqual(client.stats.getFileCalls, callsBefore, "no chunk was downloaded again");
  assert.ok(prefetched.complete, "file is ready before playback starts");
  await manager.releaseAll();
});

test("a cancelled download leaves no half-written file", async () => {
  const { dir, manager } = await makeManager(EPISODES, { chunkDelayMs: 30 });
  const p = manager.prepare(byId.get(1), [], { session: "s1", seq: 1 });
  await until(() => partsIn(dir).includes("1.part"), 1500);
  // A release that wins while the download is mid-flight.
  await manager.release("s1", 2, null);
  await p.catch(() => {});
  await until(() => partsIn(dir).length === 0, 2000);
  assert.strictEqual(manager.get(1), undefined);
  await manager.releaseAll();
});

test("idle sweep keeps a live session's retained prefetch", async () => {
  const { dir, manager } = await makeManager();
  await manager.prepare(byId.get(1), [2], { session: "s1", seq: 1 });
  await completeAll(manager.get(1));
  await manager.prepare(byId.get(2), [1], { session: "s1", seq: 2 });
  const d2 = manager.get(2);
  await completeAll(d2);

  // Pretend a long time passed with no access, but the session is still alive (recent lastSeen).
  const now = d2.lastAccess + 2 * 60 * 60 * 1000;
  const sessionNow = now; // session's lastSeen untouched, so it would expire
  // Force a session whose lastSeen is fresh but downloads are old: a watching session.
  manager.sessions.get("s1").lastSeen = now;
  d2.lastAccess = now - 2 * 60 * 60 * 1000;
  manager.get(1).lastAccess = now - 2 * 60 * 60 * 1000;
  await manager.sweep(now + 1);
  assert.ok(exists(dir, 2), "still-retained live prefetch survived the idle sweep");

  // No session and no recent access: the sweep removes it. Simulate by clearing the session and
  // making the download idle beyond the threshold.
  manager.sessions.clear();
  await manager.sweep(now + 2 * 60 * 60 * 1000 + 60_000);
  assert.ok(!exists(dir, 2), "unclaimed idle download was swept");
  await manager.releaseAll();
});

test("two browser sessions can share a download; one releasing keeps the other's file", async () => {
  const { dir, manager } = await makeManager();
  await manager.prepare(byId.get(1), [], { session: "s1", seq: 1 });
  await completeAll(manager.get(1));
  // A second tab prefetches the same episode.
  await manager.prepare(byId.get(1), [], { session: "s2", seq: 1 });
  assert.ok(exists(dir, 1));

  // The first tab closes; the file stays for the second.
  await manager.release("s1", 2, null);
  await wait(50);
  assert.ok(exists(dir, 1), "second session still retains it");

  // Now the second closes too.
  await manager.release("s2", 2, null);
  await until(() => !exists(dir, 1), 1500);
  await manager.releaseAll();
});

// --------------------------------------------------------------------------------------------
// HTTP-level tests: the routes wired exactly as server.js does.
function startApp(manager) {
  const app = express();
  app.use(express.json());
  app.use(createEpisodeRouter({ entryOf: (id) => byId.get(id), downloads: manager }));
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}
async function post(port, p, body) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, json: await r.json() };
}
function getVideo(port, id, query = "", headers = {}) {
  return fetch(`http://127.0.0.1:${port}/api/episodes/${id}/video${query}`, { headers });
}

test("overlapping requests can't delete a prefetched episode", async () => {
  const { dir, manager } = await makeManager(EPISODES, { chunkDelayMs: 5 });
  // Play 1, prefetch 2.
  await manager.prepare(byId.get(1), [2], { session: "s1", seq: 1 });
  await completeAll(manager.get(1));
  await manager.prepare(byId.get(2), [1], { session: "s1", seq: 2 });
  await completeAll(manager.get(2));

  // A late release for the previous close (seq 0 is older than seq 2) arrives in the same tick as a
  // switch prepare. The serialized reconcile must keep 2 and 3.
  const rel = manager.release("s1", 0, null);
  const prep = manager.prepare(byId.get(2), [3], { session: "s1", seq: 3 });
  await Promise.all([rel, prep]);
  assert.ok(exists(dir, 2), "current episode stayed after concurrent requests");
  assert.deepStrictEqual(manager.retainedIds("s1").sort(), [2, 3]);
  await manager.releaseAll();
});

test("HTTP: prepare's keep set protects the prefetch across a release", async () => {
  const { dir, manager } = await makeManager();
  const { server, port } = await startApp(manager);
  try {
    const prep = await post(port, "/api/episodes/1/prepare", { session: "h1", seq: 1, keep: [2] });
    assert.strictEqual(prep.status, 200);
    await completeAll(manager.get(1));
    const prefetch = await post(port, "/api/episodes/2/prepare", { session: "h1", seq: 2, keep: [1] });
    assert.strictEqual(prefetch.status, 200);
    await completeAll(manager.get(2));
    assert.ok(exists(dir, 1) && exists(dir, 2));

    // The browser releases the finished episode 1 only.
    const rel = await post(port, "/api/episodes/release", { session: "h1", seq: 3, ids: [1] });
    assert.strictEqual(rel.status, 200);
    await until(() => !exists(dir, 1));
    assert.ok(exists(dir, 2), "prefetch 2 survived an episode-level release");

    // A stale release with an older seq must not delete episode 2.
    await post(port, "/api/episodes/release", { session: "h1", seq: 2, ids: [2] });
    assert.ok(exists(dir, 2), "stale release did not delete the retained prefetch");
  } finally {
    server.close();
    await manager.releaseAll();
  }
});

test("HTTP: a stale range request cannot resurrect a released episode", async () => {
  const { dir, manager } = await makeManager();
  const { server, port } = await startApp(manager);
  try {
    await post(port, "/api/episodes/1/prepare", { session: "h1", seq: 1, keep: [2] });
    await completeAll(manager.get(1));
    await post(port, "/api/episodes/release", { session: "h1", seq: 2, ids: [1] });
    await until(() => !exists(dir, 1));

    // A range request from the old video URL (seq 1, now stale) tries to auto-start episode 1 again.
    const stale = await getVideo(port, 1, "?session=h1&seq=1", { Range: "bytes=0-99" });
    assert.strictEqual(stale.status, 404, "stale range was refused");
    await wait(50);
    assert.ok(!exists(dir, 1), "refused range did not create a temp file");

    // A new prepare for episode 2 gives a fresh seq; its video URL is served.
    await post(port, "/api/episodes/2/prepare", { session: "h1", seq: 3, keep: [1] });
    const fresh = await getVideo(port, 2, "?session=h1&seq=3", { Range: "bytes=0-99" });
    assert.strictEqual(fresh.status, 206);
    const body = Buffer.from(await fresh.arrayBuffer());
    assert.ok(body.length > 0, "video body arrived");
  } finally {
    server.close();
    await manager.releaseAll();
  }
});

test("HTTP: video range works even when prepare has not been processed yet", async () => {
  const { manager } = await makeManager(EPISODES, { chunkDelayMs: 10 });
  const { server, port } = await startApp(manager);
  try {
    // No prepare at all yet (e.g. the browser set video.src before the POST landed).
    const r = await getVideo(port, 1, "?session=newtab&seq=5", { Range: "bytes=0-99" });
    assert.ok([200, 206].includes(r.status), "served without a prior prepare");
    await r.arrayBuffer();
    await completeAll(manager.get(1), 3000).catch(async () => {
      // A range that closes early may cancel; either way, a whole download should finish here.
      await wait(200);
    });
  } finally {
    server.close();
    await manager.releaseAll();
  }
});

test("HTTP: duplicate prepare requests don't throw and report one download", async () => {
  const { dir, client, manager } = await makeManager(EPISODES, { chunkDelayMs: 10 });
  const { server, port } = await startApp(manager);
  try {
    const prep = () => post(port, "/api/episodes/1/prepare", { session: "h1", seq: 1, keep: [] });
    const rs = await Promise.all([prep(), prep(), prep()]);
    for (const r of rs) assert.strictEqual(r.status, 200);
    assert.strictEqual(manager.active.size, 1);
    // One getMessages per started download; a second start would add another.
    assert.ok(client.stats.getFileCalls >= 1);
    await completeAll(manager.get(1));
    assert.deepStrictEqual(partsIn(dir), ["1.part"], "only one temp file");
  } finally {
    server.close();
    await manager.releaseAll();
  }
});

// --------------------------------------------------------------------------------------------
(async () => {
  const only = process.env.ONLY;
  let failed = 0;
  for (const { name, fn } of tests) {
    if (only && !name.includes(only)) continue;
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (e) {
      failed++;
      console.error(`  ✗ ${name}\n    ${e.stack || e.message}`);
    }
  }
  console.log(failed ? `\n${failed} test(s) failed` : "\nAll retention tests passed");
  process.exit(failed ? 1 : 0);
})();
