// Episode retention endpoints: prepare, release and range-streaming.
//
// Retention is decided by the DownloadManager (lib/downloads.js). These routes only translate HTTP
// requests into that vocabulary. Every prepare/release carries a per-page `session` and a
// monotonically increasing `seq`; the manager discards decisions older than the newest one it
// applied, so a beacon racing a fetch can't undo a newer retain set.
const express = require("express");

const CHUNK_STEP = 256 * 1024;

function retentionOf(body) {
  const session =
    typeof body?.session === "string" || typeof body?.session === "number" ? String(body.session) : undefined;
  const raw = body?.seq;
  const seq = raw == null || raw === "" ? undefined : Number(raw);
  return { session, seq: Number.isFinite(seq) ? seq : undefined };
}

// entryOf(id) returns the catalog entry for an episode id, or undefined.
function createEpisodeRouter({ entryOf, downloads }) {
  const router = express.Router();

  // Start downloading an episode. `keep` lists other episode ids to keep (the prefetched next
  // episode); anything else on disk is deleted, unless another browser session still wants it.
  router.post("/api/episodes/:id/prepare", async (req, res) => {
    const entry = entryOf(Number(req.params.id));
    if (!entry) return res.status(404).json({ error: "Unknown episode" });
    const keep = (req.body?.keep || []).map(Number).filter((id) => entryOf(id));
    const { session, seq } = retentionOf(req.body);
    try {
      const d = await downloads.prepare(entry, keep, { session, seq });
      if (!d) return res.json({ ok: false, superseded: true, retained: downloads.retainedIds(session) });
      res.json({ ...d.status(), retained: downloads.retainedIds(session) });
    } catch (e) {
      console.error(e);
      res.status(502).json({ error: e.message });
    }
  });

  // The browser no longer needs these episodes: `ids`, or everything when the list is absent. Only
  // that session's retain set shrinks; files some session (or open response) still wants stay. A
  // stale notification is acknowledged but changes nothing.
  router.post("/api/episodes/release", async (req, res) => {
    const ids = req.body?.ids;
    const { session, seq } = retentionOf(req.body);
    await downloads.release(session, seq, Array.isArray(ids) ? ids.map(Number) : null);
    res.json({ ok: true, retained: downloads.retainedIds(session) });
  });

  // Streams an episode with HTTP range support, waiting for chunks that are still downloading.
  router.get("/api/episodes/:id/video", async (req, res) => {
    const id = Number(req.params.id);
    const entry = entryOf(id);
    if (!entry) return res.status(404).end();
    // The video URL carries the same session/seq as the prepare, so a range request that races the
    // prepare can still be served, while a stale one for an episode the user already released can't
    // resurrect the file.
    const options = { session: req.query.session, seq: req.query.seq };
    let d = downloads.get(id);
    if (!d) {
      if (!downloads.canAutoStart(id, options)) return res.status(404).end();
      try {
        d = await downloads.ensure(entry);
      } catch (e) {
        return res.status(502).end();
      }
      if (!d) return res.status(404).end();
    }
    d.lastAccess = Date.now();

    const size = d.size;
    let start = 0;
    let end = size - 1;
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range) {
      if (range[1] === "" && range[2] !== "") {
        start = Math.max(0, size - Number(range[2]));
      } else {
        start = Number(range[1] || 0);
        if (range[2] !== "") end = Math.min(Number(range[2]), size - 1);
      }
      if (start >= size || start > end) {
        return res.status(416).set("Content-Range", `bytes */${size}`).end();
      }
      res.status(206).set("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    res.set({
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Content-Type": entry.mime.startsWith("video/") ? entry.mime : "video/mp4",
      "Cache-Control": "no-store",
    });

    // An open response is a claim too: the file can't be deleted from under the player even if a
    // stale release arrives while the browser is still reading it. If the prepare that owns this
    // URL hasn't landed yet, hold the episode for that session until it does.
    downloads.expect(options.session, options.seq, id);
    const unpin = downloads.pin(id);
    let closed = false;
    req.on("close", () => (closed = true));
    try {
      for (let pos = start; pos <= end && !closed; pos += CHUNK_STEP) {
        const last = Math.min(pos + CHUNK_STEP - 1, end);
        await d.waitFor(pos, last);
        if (closed) break;
        d.lastAccess = Date.now();
        const buf = await d.read(pos, last - pos + 1);
        if (!res.write(buf)) await new Promise((r) => res.once("drain", r));
      }
      res.end();
    } catch {
      res.destroy();
    } finally {
      unpin(); // now the file can be dropped if no session wants it anymore
    }
  });

  return router;
}

module.exports = { createEpisodeRouter, retentionOf };
