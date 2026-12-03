// Preview images for episode cards.
//
// The channel's files have no Telegram thumbnails, so we make one: ffmpeg seeks to the middle of the
// episode through a local "range" endpoint that pulls only the requested bytes from Telegram (the
// file index plus a couple of MB around the frame), never the whole episode. Results are small JPEGs
// cached in data/thumbs.
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const bigInt = require("big-integer");
const { Api } = require("telegram");

const THUMB_DIR = path.join(__dirname, "..", "data", "thumbs");
const CHUNK = 512 * 1024;
const MAX_PARALLEL = 2;

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

class ThumbService {
  constructor(client, channel, port) {
    this.client = client;
    this.channel = channel;
    this.port = port;
    this.locations = new Map(); // id -> { dcId, location }
    this.chunkCache = new Map(); // `${id}:${i}` -> Buffer (small LRU)
    this.pending = new Map(); // id -> Promise<path|null>
    this.queue = [];
    this.running = 0;
    this.failed = new Set();
    fs.mkdirSync(THUMB_DIR, { recursive: true });
    if (!hasFfmpeg) console.warn("ffmpeg not found: episode previews are disabled (brew install ffmpeg)");
  }

  file(id) {
    return path.join(THUMB_DIR, `${id}.jpg`);
  }

  // Returns the JPEG path, generating it if needed (null if it can't be made).
  async get(entry) {
    const out = this.file(entry.id);
    if (fs.existsSync(out)) return out;
    if (!hasFfmpeg || this.failed.has(entry.id)) return null;
    if (!this.pending.has(entry.id)) {
      const p = new Promise((resolve) => this.queue.push({ entry, resolve })).finally(() =>
        this.pending.delete(entry.id)
      );
      this.pending.set(entry.id, p);
      this.pump();
    }
    return this.pending.get(entry.id);
  }

  pump() {
    while (this.running < MAX_PARALLEL && this.queue.length) {
      // Newest requests first: those are the cards on screen right now.
      const { entry, resolve } = this.queue.pop();
      this.running++;
      this.generate(entry)
        .then(resolve, (e) => {
          this.failed.add(entry.id);
          console.warn(`preview #${entry.id} failed: ${e.message}`);
          resolve(null);
        })
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }

  generate(entry) {
    const out = this.file(entry.id);
    const tmp = `${out}.tmp.jpg`;
    const at = Math.round((entry.duration || 1300) * 0.4);
    const src = `http://127.0.0.1:${this.port}/api/episodes/${entry.id}/raw`;
    return new Promise((resolve, reject) => {
      const ff = spawn("ffmpeg", [
        "-loglevel", "error", "-y",
        "-ss", String(at), "-i", src,
        "-vf", "thumbnail=40,scale=480:-2", "-frames:v", "1", "-q:v", "5", tmp,
      ]);
      let err = "";
      ff.stderr.on("data", (d) => (err += d));
      const timer = setTimeout(() => ff.kill("SIGKILL"), 60000);
      ff.on("close", async (code) => {
        clearTimeout(timer);
        if (code === 0 && fs.existsSync(tmp)) {
          await fsp.rename(tmp, out);
          resolve(out);
        } else {
          await fsp.rm(tmp, { force: true });
          reject(new Error(err.trim().split("\n").pop() || `ffmpeg exited ${code}`));
        }
      });
    });
  }

  async location(id, refresh) {
    if (!refresh && this.locations.has(id)) return this.locations.get(id);
    const [msg] = await this.client.getMessages(this.channel, { ids: [id] });
    const doc = msg && msg.media && msg.media.document;
    if (!doc) throw new Error("no file");
    const loc = {
      dcId: doc.dcId,
      location: new Api.InputDocumentFileLocation({
        id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference, thumbSize: "",
      }),
    };
    this.locations.set(id, loc);
    return loc;
  }

  async chunk(id, i) {
    const key = `${id}:${i}`;
    if (this.chunkCache.has(key)) return this.chunkCache.get(key);
    let loc = await this.location(id);
    let bytes;
    for (let attempt = 0; ; attempt++) {
      try {
        const sender = await this.client.getSender(loc.dcId);
        const res = await this.client.invokeWithSender(
          new Api.upload.GetFile({ location: loc.location, offset: bigInt(i * CHUNK), limit: CHUNK }),
          sender
        );
        bytes = res.bytes;
        break;
      } catch (e) {
        if (attempt >= 3) throw e;
        if ((e.errorMessage || "").includes("FILE_REFERENCE")) loc = await this.location(id, true);
        else if (e.seconds) await new Promise((r) => setTimeout(r, e.seconds * 1000));
      }
    }
    this.chunkCache.set(key, bytes);
    if (this.chunkCache.size > 24) this.chunkCache.delete(this.chunkCache.keys().next().value);
    return bytes;
  }

  // Express handler: serves arbitrary byte ranges of an episode straight from Telegram (for ffmpeg).
  async serveRange(entry, req, res) {
    const size = entry.size;
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    let start = 0;
    let end = size - 1;
    if (m) {
      start = Number(m[1] || 0);
      if (m[2]) end = Math.min(Number(m[2]), size - 1);
      if (start >= size) return res.status(416).set("Content-Range", `bytes */${size}`).end();
      res.status(206).set("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    res.set({ "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1), "Content-Type": "video/mp4" });
    let closed = false;
    req.on("close", () => (closed = true));
    try {
      for (let pos = start; pos <= end && !closed; ) {
        const i = Math.floor(pos / CHUNK);
        const buf = await this.chunk(entry.id, i);
        const from = pos - i * CHUNK;
        const to = Math.min(buf.length, end - i * CHUNK + 1);
        if (from >= to) break;
        if (!res.write(buf.subarray(from, to))) await new Promise((r) => res.once("drain", r));
        pos += to - from;
      }
      res.end();
    } catch {
      res.destroy();
    }
  }
}

module.exports = { ThumbService, hasFfmpeg };
