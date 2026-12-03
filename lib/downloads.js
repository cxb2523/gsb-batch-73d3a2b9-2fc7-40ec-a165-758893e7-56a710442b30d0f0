// Temporary episode downloads.
//
// Each episode is pulled from Telegram in 512 KB chunks by a few parallel workers and written to a temp
// file. The video endpoint can stream bytes as soon as their chunk lands, so playback starts before the
// download finishes. When the player seeks to a part that is not downloaded yet, the workers jump there.
// Files are deleted when the episode ends, the player closes, another episode starts, the app has been
// idle for a while, or the server restarts.
const fs = require("fs");
const fsp = fs.promises;
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const bigInt = require("big-integer");
const { Api } = require("telegram");

const CHUNK = 512 * 1024;
const WORKERS = 4;
const CACHE_DIR = path.join(os.tmpdir(), "telegram-vod-cache");

class Download extends EventEmitter {
  constructor(client, channel, entry) {
    super();
    this.setMaxListeners(100);
    this.client = client;
    this.channel = channel;
    this.id = entry.id;
    this.size = entry.size;
    this.mime = entry.mime;
    this.file = path.join(CACHE_DIR, `${entry.id}.part`);
    this.chunks = Math.ceil(this.size / CHUNK);
    this.done = new Uint8Array(this.chunks);
    this.doneCount = 0;
    this.inflight = new Set();
    this.cursor = 0;
    this.received = 0;
    this.cancelled = false;
    this.error = null;
    this.startedAt = Date.now();
    this.lastAccess = Date.now();
  }

  get complete() {
    return this.doneCount === this.chunks;
  }

  status() {
    const secs = (Date.now() - this.startedAt) / 1000;
    return {
      id: this.id,
      size: this.size,
      received: this.received,
      progress: this.size ? this.received / this.size : 0,
      complete: this.complete,
      speed: secs > 0 ? this.received / secs : 0,
      error: this.error,
    };
  }

  async start() {
    await fsp.mkdir(CACHE_DIR, { recursive: true });
    this.fd = await fsp.open(this.file, "w+");
    await this.refreshLocation();
    this.sender = await this.client.getSender(this.dcId);
    this.finished = Promise.all(Array.from({ length: WORKERS }, () => this.worker()))
      .then(() => {
        if (!this.cancelled && this.complete) this.emit("complete");
      })
      .catch((e) => {
        this.error = e.message || String(e);
        console.error(`download ${this.id} failed:`, this.error);
        this.emit("chunk");
      });
  }

  // File references expire, so fetch the message fresh before downloading.
  async refreshLocation() {
    const [msg] = await this.client.getMessages(this.channel, { ids: [this.id] });
    const doc = msg && msg.media && msg.media.document;
    if (!doc) throw new Error(`Message ${this.id} no longer has a file`);
    this.dcId = doc.dcId;
    this.location = new Api.InputDocumentFileLocation({
      id: doc.id,
      accessHash: doc.accessHash,
      fileReference: doc.fileReference,
      thumbSize: "",
    });
  }

  nextChunk() {
    for (let k = 0; k < this.chunks; k++) {
      const i = (this.cursor + k) % this.chunks;
      if (!this.done[i] && !this.inflight.has(i)) {
        this.cursor = i + 1;
        return i;
      }
    }
    return -1;
  }

  // Called when the player needs a byte that is not here yet: download from there next.
  want(byte) {
    const i = Math.floor(byte / CHUNK);
    if (i < this.chunks && !this.done[i] && !this.inflight.has(i)) this.cursor = i;
  }

  async fetchChunk(i) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.client.invokeWithSender(
          new Api.upload.GetFile({ location: this.location, offset: bigInt(i * CHUNK), limit: CHUNK, precise: false }),
          this.sender
        );
        return res.bytes;
      } catch (e) {
        if (this.cancelled) throw e;
        const msg = e.errorMessage || e.message || "";
        if (msg.includes("FILE_REFERENCE")) await this.refreshLocation();
        else if (e.newDc) this.sender = await this.client.getSender((this.dcId = e.newDc));
        else if (e.seconds) await sleep(e.seconds * 1000); // FLOOD_WAIT
        if (attempt >= 6) throw e;
        await sleep(500 * (attempt + 1));
      }
    }
  }

  async worker() {
    while (!this.cancelled) {
      const i = this.nextChunk();
      if (i < 0) return;
      this.inflight.add(i);
      try {
        const bytes = await this.fetchChunk(i);
        if (this.cancelled) return;
        await this.fd.write(bytes, 0, bytes.length, i * CHUNK);
        this.done[i] = 1;
        this.doneCount++;
        this.received += bytes.length;
        this.emit("chunk");
      } finally {
        this.inflight.delete(i);
      }
    }
  }

  // Resolves once every chunk covering [start, end] is on disk.
  waitFor(start, end) {
    const from = Math.floor(start / CHUNK);
    const to = Math.floor(end / CHUNK);
    const ready = () => {
      for (let i = from; i <= to; i++) if (!this.done[i]) return false;
      return true;
    };
    if (ready()) return Promise.resolve();
    this.want(start);
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.cancelled || this.error) {
          this.off("chunk", check);
          return reject(new Error(this.error || "cancelled"));
        }
        if (ready()) {
          this.off("chunk", check);
          resolve();
        } else {
          // Keep steering the workers at the first missing chunk of this request.
          for (let i = from; i <= to; i++) if (!this.done[i]) return this.want(i * CHUNK);
        }
      };
      this.on("chunk", check);
    });
  }

  async read(start, length) {
    const buf = Buffer.alloc(length);
    await this.fd.read(buf, 0, length, start);
    return buf;
  }

  async cancel() {
    this.cancelled = true;
    this.emit("chunk");
    await this.finished?.catch(() => {});
    await this.fd?.close().catch(() => {});
    await fsp.rm(this.file, { force: true });
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class DownloadManager {
  constructor(client, channel) {
    this.client = client;
    this.channel = channel;
    this.active = new Map();
  }

  async init() {
    await fsp.rm(CACHE_DIR, { recursive: true, force: true });
    await fsp.mkdir(CACHE_DIR, { recursive: true });
    // Nothing is kept around when nobody is watching.
    setInterval(() => {
      for (const d of this.active.values()) {
        if (Date.now() - d.lastAccess > 30 * 60 * 1000) this.release(d.id);
      }
    }, 60 * 1000).unref();
  }

  get(id) {
    return this.active.get(id);
  }

  // Start (or reuse) the download for `entry`, and delete every other episode not listed in `keep`.
  async prepare(entry, keep = []) {
    const keepSet = new Set([entry.id, ...keep]);
    for (const id of [...this.active.keys()]) if (!keepSet.has(id)) await this.release(id);
    let d = this.active.get(entry.id);
    if (d && d.error) {
      await this.release(entry.id);
      d = null;
    }
    if (!d) {
      d = new Download(this.client, this.channel, entry);
      this.active.set(entry.id, d);
      try {
        await d.start();
      } catch (e) {
        this.active.delete(entry.id);
        await d.cancel();
        throw e;
      }
      console.log(`▶ downloading #${entry.id} ${entry.name} (${(entry.size / 1e6).toFixed(0)} MB)`);
      d.on("complete", () => console.log(`✔ downloaded #${entry.id}`));
    }
    d.lastAccess = Date.now();
    return d;
  }

  async release(id) {
    const d = this.active.get(id);
    if (!d) return;
    this.active.delete(id);
    await d.cancel();
    console.log(`🗑 removed #${id}`);
  }

  async releaseAll() {
    for (const id of [...this.active.keys()]) await this.release(id);
  }
}

module.exports = { DownloadManager, CACHE_DIR };
