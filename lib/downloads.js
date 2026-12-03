// Temporary episode downloads.
//
// Each episode is pulled from Telegram in 512 KB chunks by a few parallel workers and written to a temp
// file. The video endpoint can stream bytes as soon as their chunk lands, so playback starts before the
// download finishes. When the player seeks to a part that is not downloaded yet, the workers jump there.
//
// Keeping and deleting files is decided in one place, here. A browser says what it wants to keep
// ("prepare this episode, and also keep these") or that it no longer needs something ("release these",
// or "release everything"). Requests carry a per-page session id and a strictly increasing sequence
// number, so a notification that arrives late (a beacon racing a fetch, a close after a switch) can't
// undo a newer decision. Nothing but this manager's reconcile step ever deletes a download, and it only
// deletes files that no session (and no open video response) still asks for.
const fs = require("fs");
const fsp = fs.promises;
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const bigInt = require("big-integer");
const { Api } = require("telegram");

const CHUNK = 512 * 1024;
const WORKERS = 4;
const CACHE_DIR = process.env.TVOD_CACHE_DIR
  ? path.resolve(process.env.TVOD_CACHE_DIR)
  : path.join(os.tmpdir(), "telegram-vod-cache");

// How long a browser may go quiet before its claims expire, and how long an unreferenced file may sit
// around. A session that is still watching stays alive through its downloads' lastAccess.
const SESSION_IDLE_MS = 30 * 60 * 1000;
const DOWNLOAD_IDLE_MS = 30 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;

class Download extends EventEmitter {
  constructor(client, channel, entry, options = {}) {
    super();
    this.setMaxListeners(100);
    this.client = client;
    this.channel = channel;
    this.id = entry.id;
    this.size = entry.size;
    this.mime = entry.mime;
    this.cacheDir = options.cacheDir || CACHE_DIR;
    this.file = path.join(this.cacheDir, `${entry.id}.part`);
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.maxAttempts = options.maxAttempts ?? 6;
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
    this.fd = null;
    this.startPromise = null;
    this.workers = null; // raw Promise.allSettled(worker()) — awaiting this never deadlocks
    this.finished = null; // the post-processing chain that emits "failed"/"complete"
    this.cancelPromise = null;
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

  start() {
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      await fsp.mkdir(this.cacheDir, { recursive: true });
      if (this.cancelled) return;
      this.fd = await fsp.open(this.file, "w+");
      // A release may have arrived while the file was being opened. In that case cancel()'s rm may
      // even have run before open() returned, so remove the file again on this path.
      if (this.cancelled) {
        await this.closeFd();
        await fsp.rm(this.file, { force: true });
        return;
      }
      await this.refreshLocation();
      if (this.cancelled) {
        await this.closeFd();
        await fsp.rm(this.file, { force: true });
        return;
      }
      this.sender = await this.client.getSender(this.dcId);
      const workers = Array.from({ length: WORKERS }, () => this.worker());
      // Wait for every worker to stop, not just the first failure: closing the file and deleting it
      // while another worker is mid-write would leave a broken temp file behind.
      this.workers = Promise.allSettled(workers);
      this.finished = this.workers.then((results) => {
        if (this.cancelled) return;
        const bad = results.find((r) => r.status === "rejected");
        if (bad) {
          const e = bad.reason;
          this.error = (e && (e.errorMessage || e.message)) || String(e);
          console.error(`download ${this.id} failed:`, this.error);
          this.emit("failed", this.error);
        } else if (this.complete) {
          this.emit("complete");
        }
      });
      this.finished.catch(() => {});
    })();
    // start() itself must not reject when a worker fails: the failure is delivered through "failed"
    // (and status().error) so the manager can clean the file up without a double cancel. Callers that
    // fail before workers start (no file to fetch, no sender) still reject here.
    this.startPromise.catch(() => {});
    return this.startPromise;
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
        if (attempt >= this.maxAttempts) throw e;
        await sleep(this.retryDelayMs * (attempt + 1));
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
        this.lastAccess = Date.now();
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
    if (this.cancelled || this.error) return Promise.reject(new Error(this.error || "cancelled"));
    this.want(start);
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.cancelled || this.error) {
          cleanup();
          return reject(new Error(this.error || "cancelled"));
        }
        if (ready()) {
          cleanup();
          resolve();
        } else {
          // Keep steering the workers at the first missing chunk of this request.
          for (let i = from; i <= to; i++) if (!this.done[i]) return this.want(i * CHUNK);
        }
      };
      const cleanup = () => {
        this.off("chunk", check);
        this.off("failed", check);
      };
      this.on("chunk", check);
      this.on("failed", check);
      check(); // the download may already have failed before this listener was attached
    });
  }

  async read(start, length) {
    if (!this.fd) throw new Error("download is closed");
    const buf = Buffer.alloc(length);
    await this.fd.read(buf, 0, length, start);
    return buf;
  }

  async closeFd() {
    const fd = this.fd;
    this.fd = null;
    if (fd) await fd.close().catch(() => {});
  }

  // Stops the workers, closes the file and removes it. Safe to call more than once, and at any point
  // during start(), so a failure or a cancel never leaves a half-written .part behind.
  cancel() {
    if (this.cancelPromise) return this.cancelPromise;
    this.cancelPromise = (async () => {
      this.cancelled = true;
      this.emit("chunk");
      await this.startPromise?.catch(() => {});
      await (this.workers || this.finished)?.catch(() => {});
      await this.closeFd();
      await fsp.rm(this.file, { force: true });
    })();
    return this.cancelPromise;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class DownloadManager extends EventEmitter {
  constructor(client, channel, options = {}) {
    super();
    this.client = client;
    this.channel = channel;
    this.cacheDir = options.cacheDir || CACHE_DIR;
    this.sessionIdleMs = options.sessionIdleMs ?? SESSION_IDLE_MS;
    this.downloadIdleMs = options.downloadIdleMs ?? DOWNLOAD_IDLE_MS;
    this.sweepIntervalMs = options.sweepIntervalMs ?? SWEEP_INTERVAL_MS;
    this.retryDelayMs = options.retryDelayMs;
    this.maxAttempts = options.maxAttempts;
    this.active = new Map(); // id -> Download
    this.starting = new Map(); // id -> Promise<Download|null> (one start per episode, ever)
    this.sessions = new Map(); // session key -> { seq, ids: Set<id>, lastSeen }
    this.pins = new Map(); // id -> number of open responses still reading it
    this._reconcileChain = Promise.resolve(); // reconciles run one at a time, seeing the latest sets
  }

  async init() {
    await fsp.rm(this.cacheDir, { recursive: true, force: true });
    await fsp.mkdir(this.cacheDir, { recursive: true });
    // Nothing is kept around when nobody is watching. Expiring sessions and idle downloads both go
    // through the same reconcile rule, so a retained prefetch is never swept away.
    if (this.sweepIntervalMs > 0) {
      setInterval(() => this.sweep().catch(() => {}), this.sweepIntervalMs).unref();
    }
  }

  get(id) {
    return this.active.get(id);
  }

  // ---------- retention bookkeeping ----------
  // A request without a session id keeps the old "one watcher" behaviour; modern clients always send
  // one. The key is part of the map, never an episode id, so it can't collide with a real session.
  _sessionKey(session) {
    return session == null || session === "" ? "__legacy__" : String(session);
  }

  // Applies a request's sequence number. A sequence that is not newer than the last applied one is
  // stale (it reached the server after a newer decision) and must not change anything. Returns
  // undefined for a stale request so callers can tell "superseded" apart from "no session" (which
  // keeps the pre-session behaviour).
  _touchSession(session, seq) {
    const key = this._sessionKey(session);
    let s = this.sessions.get(key);
    if (!s) {
      s = { seq: null, ids: new Set(), lastSeen: 0 };
      this.sessions.set(key, s);
    }
    if (seq != null && Number.isFinite(Number(seq)) && s.seq != null && Number(seq) <= s.seq) {
      return null;
    }
    if (seq != null && Number.isFinite(Number(seq))) s.seq = Number(seq);
    s.lastSeen = Date.now();
    return s;
  }

  // The union of everything any browser session (or open video response) asked to keep.
  _keepSet() {
    const keep = new Set();
    for (const s of this.sessions.values()) for (const id of s.ids) keep.add(id);
    for (const id of this.pins.keys()) keep.add(id);
    return keep;
  }

  retainedIds(session) {
    const s = this.sessions.get(this._sessionKey(session));
    return s ? [...s.ids] : [];
  }

  // An open video response pins its file until the response closes; it must not be deleted from under
  // the player even if a stale release or a session update arrives meanwhile.
  pin(id) {
    this.pins.set(id, (this.pins.get(id) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const n = (this.pins.get(id) || 1) - 1;
      if (n <= 0) this.pins.delete(id);
      else this.pins.set(id, n);
      // The response may have been the only thing keeping an old episode alive after a switch.
      this.reconcile().catch(() => {});
    };
  }

  // ---------- prepare / release ----------
  // `keep` is the extra retain set (typically the prefetched next episode). The episode itself is
  // always retained. Returns null when the request was superseded by a newer one.
  async prepare(entry, keep = [], options = {}) {
    const { session, seq } = options;
    const touched = this._touchSession(session, seq);
    if (!touched) return null;
    const ids = new Set([entry.id]);
    for (const id of keep) {
      const n = Number(id);
      if (Number.isFinite(n)) ids.add(n);
    }
    touched.ids = ids;
    await this.reconcile();
    const d = await this._ensureDownload(entry);
    if (!d) return null;
    // A newer release or prepare may have landed while this one was waiting for the shared start.
    // If so its decision stands, and a file this request started must not outlive it.
    if (seq != null && touched.seq !== Number(seq)) {
      await this.reconcile();
      return null;
    }
    d.lastAccess = Date.now();
    return d;
  }

  // Start or reuse an episode without changing anyone's retain set. Used by the video endpoint when a
  // browser asks for bytes before its prepare request has been processed.
  async ensure(entry) {
    const d = await this._ensureDownload(entry);
    if (d) d.lastAccess = Date.now();
    return d;
  }

  // Whether a video request may auto-start a download. If the session is known and has since dropped
  // this episode (a close, a switch, or an expired session), refuse: a stale range request must not
  // resurrect a file the user already released. Downloads that are still running are always served.
  //
  // A range whose `seq` is newer than the last decision applied to the session belongs to a prepare
  // that is still in flight (the video element opens its URL before the POST is answered), so it is
  // allowed: if that prepare or a later one does not retain the episode, reconcile removes the file
  // as soon as the response's pin is released.
  canAutoStart(id, options = {}) {
    const { session, seq } = options;
    if (session == null || session === "") return true;
    const s = this.sessions.get(this._sessionKey(session));
    if (!s) return true; // prepare hasn't arrived yet; it will reconcile shortly
    if (s.ids.has(Number(id))) return true;
    const n = seq == null || seq === "" ? undefined : Number(seq);
    if (!Number.isFinite(n)) return false; // no sequence: can't prove this is newer than the decision
    return s.seq == null || n > s.seq;
  }

  // A video response was served for a session/seq whose prepare may still be in flight. Record the
  // episode as temporarily wanted by that session, so the unpin reconcile at the end of the response
  // doesn't delete a file the incoming prepare is about to adopt. A prepare with that seq replaces
  // the set; anything never confirmed expires with the session in sweep().
  expect(session, seq, id) {
    const n = seq == null || seq === "" ? undefined : Number(seq);
    if (session == null || session === "" || !Number.isFinite(n)) return;
    const key = this._sessionKey(session);
    let s = this.sessions.get(key);
    if (!s) {
      s = { seq: null, ids: new Set(), lastSeen: Date.now() };
      this.sessions.set(key, s);
    }
    if (s.seq != null && n <= s.seq) return; // stale URL: nothing to anticipate
    s.ids.add(Number(id));
    s.lastSeen = Date.now();
  }

  // The browser no longer needs the listed episodes (`ids`), or everything (`ids` null/undefined).
  // This only updates that session's retain set; reconcile deletes files no session still wants.
  async release(session, seq, ids = null) {
    const touched = this._touchSession(session, seq);
    if (!touched) return false;
    if (ids == null) touched.ids.clear();
    else for (const id of ids) touched.ids.delete(Number(id));
    await this.reconcile();
    return true;
  }

  // Deletes every file, regardless of sessions. Shutdown and tests only.
  async releaseAll() {
    this.sessions.clear();
    this.pins.clear();
    for (const id of [...this.active.keys()]) await this._drop(id);
    // A start that was in flight when shutdown began must not resurrect a file either.
    await Promise.allSettled([...this.starting.values()]);
    for (const id of [...this.active.keys()]) await this._drop(id);
  }

  // One download per episode, shared by every concurrent prepare that asks for it. Callers that
  // arrive while a start is in progress wait for that start instead of opening a second file.
  async _ensureDownload(entry) {
    const id = entry.id;
    for (;;) {
      const existing = this.active.get(id);
      if (existing && !existing.error && !existing.cancelled) {
        existing.lastAccess = Date.now();
        return existing;
      }
      if (existing) await this._drop(id);

      const pending = this.starting.get(id);
      if (pending) {
        const d = await pending;
        if (d && !d.cancelled && !d.error) return d;
        if (d && d.error) throw new Error(d.error); // the shared start failed; don't start another
        if (d === null) {
          // Cancelled before it could start. Only a request still holding a claim (or an open
          // response) may try again; a release that won the race must not be turned into a new
          // download by the prepare it interrupted.
          if (!this._keepSet().has(id)) return null;
        }
        continue;
      }

      let p;
      p = (async () => {
        const d = new Download(this.client, this.channel, entry, {
          cacheDir: this.cacheDir,
          retryDelayMs: this.retryDelayMs,
          maxAttempts: this.maxAttempts,
        });
        let failed = false;
        // A download that fails after starting must not leave a half-written temp file, and must not
        // stay in `active` pretending it can be streamed.
        d.once("failed", () => {
          failed = true;
          if (this.active.get(id) === d) {
            this.active.delete(id);
            d.cancel().catch(() => {});
            console.log(`🗑 removed #${id} (download failed)`);
          }
          this.emit("failed", id);
        });
        this.active.set(id, d);
        try {
          await d.start();
        } catch (e) {
          if (this.active.get(id) === d) this.active.delete(id);
          await d.cancel();
          this.emit("failed", id);
          throw e;
        }
        if (failed || (d.cancelled && !d.error)) {
          if (this.active.get(id) === d) this.active.delete(id);
          // A worker failure is reported to the caller; a cancel is not an error, it just means the
          // episode stopped being wanted while the file was opening.
          if (failed) throw new Error(d.error || "download failed");
          return null;
        }
        console.log(`▶ downloading #${entry.id} ${entry.name} (${(entry.size / 1e6).toFixed(0)} MB)`);
        d.on("complete", () => console.log(`✔ downloaded #${entry.id}`));
        return d;
      })().finally(() => {
        // Clear the slot before any waiter resumes, so a waiter that sees a cancelled start can
        // retry instead of resolving against a stale promise.
        if (this.starting.get(id) === p) this.starting.delete(id);
      });
      this.starting.set(id, p);
      const d = await p;
      if (d) return d;
      // The start was cancelled or failed. If no session wants the episode anymore (the release that
      // cancelled it was the latest decision), don't turn that into a fresh download.
      if (!this._keepSet().has(id)) return null;
    }
  }

  // Deletes exactly one download, if it exists. Internal (reconcile/failure/shutdown); browsers go
  // through release() so that a retained file is never removed.
  async _drop(id) {
    const d = this.active.get(id);
    if (!d) return false;
    this.active.delete(id);
    await d.cancel();
    console.log(`🗑 removed #${id}`);
    return true;
  }

  // The single place that deletes files for retention reasons: anything not in the union of all
  // sessions' and open responses' retain sets is no longer needed. Calls are serialized, so two
  // requests racing cannot both read an old set and delete a file a newer one just retained. Each
  // run re-reads the sets, so the last one always reflects the newest decision.
  reconcile() {
    const run = this._reconcileChain.then(() => this._reconcileOnce());
    this._reconcileChain = run.catch(() => {});
    return run;
  }

  async _reconcileOnce() {
    const keep = this._keepSet();
    for (const id of [...this.active.keys()]) {
      if (!keep.has(id)) await this._drop(id);
    }
  }

  // Idle maintenance. Sessions that have been quiet (counting their downloads being read) for too
  // long expire, which drops their claims. Then only downloads outside the remaining retain set and
  // untouched for a while are removed. A live session's prefetch is kept.
  async sweep(now = Date.now()) {
    for (const [key, s] of this.sessions) {
      let last = s.lastSeen;
      for (const id of s.ids) {
        const d = this.active.get(id);
        if (d && d.lastAccess > last) last = d.lastAccess;
      }
      if (now - last > this.sessionIdleMs) this.sessions.delete(key);
    }
    const keep = this._keepSet();
    for (const [id, d] of [...this.active]) {
      if (!keep.has(id) && now - d.lastAccess >= this.downloadIdleMs) await this._drop(id);
    }
  }
}

module.exports = { DownloadManager, Download, CACHE_DIR, CHUNK, SESSION_IDLE_MS, DOWNLOAD_IDLE_MS };
