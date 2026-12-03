/*
 * GridCast renderer
 *
 * Unified per-cell stream-source lifecycle.
 *
 * All three ways of feeding a source into a cell go through
 * `GridCastPlayer.loadSource(videoId, source, options)`:
 *   1. the "Load Stream" modal  (window.api.loadStreamOrFile)
 *   2. clicking a playlist item (createPlaylistItem)
 *   3. startup restore           (restoreLastPlayed)
 *
 * Before a new source is bound, the cell's previous HLS instance is destroyed,
 * every listener attached to the video element / HLS emitter is removed and
 * the media element is reset.  A load generation token makes stale asynchronous
 * callbacks (manifest/error events from an already-replaced source) harmless.
 *
 * Persistence keys are unchanged from the original app:
 *   localStorage["lastPlayed-<videoId>"]  -> last *successfully* loaded source
 *   localStorage["videoSource-<videoId>"] -> modal input scratch value
 *
 * A failed load never overwrites "lastPlayed" and rolls the cell back to the
 * previous committed (playable) source so the cell keeps working.
 * Cell-owned object URLs created for local files are revoked as soon as they
 * are no longer the active source (switch away / Remove Video).
 */
(function () {
    "use strict";

    var LAST_PLAYED_PREFIX = "lastPlayed-";
    var SOURCE_SCRATCH_PREFIX = "videoSource-";
    var VIDEO_IDS = ["video1", "video2", "video3", "video4"];
    var CELL_EVENT = "gridcast:cell";

    /** Per-cell runtime state, keyed by video id. */
    var cellStates = new Map();

    /* ------------------------------------------------------------------ */
    /* Storage helpers (same localStorage fields as the original code)     */
    /* ------------------------------------------------------------------ */

    function storageGet(key) {
        try {
            return window.localStorage.getItem(key);
        } catch (err) {
            console.warn("[GridCast] localStorage read failed:", key, err);
            return null;
        }
    }

    function storageSet(key, value) {
        try {
            window.localStorage.setItem(key, value);
            return true;
        } catch (err) {
            console.warn("[GridCast] localStorage write failed:", key, err);
            return false;
        }
    }

    function lastPlayedKey(videoId) {
        return LAST_PLAYED_PREFIX + videoId;
    }

    function sourceScratchKey(videoId) {
        return SOURCE_SCRATCH_PREFIX + videoId;
    }

    function collectLastPlayed() {
        var result = {};
        VIDEO_IDS.forEach(function (videoId) {
            var source = storageGet(lastPlayedKey(videoId));
            if (source) {
                result[videoId] = source;
            }
        });
        return result;
    }

    /* ------------------------------------------------------------------ */
    /* Environment / feature helpers                                       */
    /* ------------------------------------------------------------------ */

    function getHlsCtor() {
        // `Hls` is provided by the hls.js <script> tag (or by a test mock that
        // installs a controllable Hls before the page scripts run).
        try {
            if (typeof Hls !== "undefined" && Hls) {
                return Hls;
            }
        } catch (err) {
            /* bare identifier is unresolvable in this scope */
        }
        if (typeof window !== "undefined" && window.Hls) {
            return window.Hls;
        }
        return null;
    }

    function hlsEventName(HlsCtor, member, fallback) {
        if (HlsCtor && HlsCtor.Events && typeof HlsCtor.Events[member] === "string") {
            return HlsCtor.Events[member];
        }
        return fallback;
    }

    /**
     * Decide whether a source should be driven by HLS.js.
     *
     * Preserves the original behaviour: any text/URL source is handed to HLS
     * when the runtime supports it (this is what makes M3U8 work in Chromium
     * and what a controllable HLS mock hooks into).  Object URLs produced from
     * local <input type="file"> selections are plain media and use the native
     * <video> path.
     */
    function shouldUseHls(source, HlsCtor) {
        if (!HlsCtor || typeof HlsCtor.isSupported !== "function") {
            return false;
        }
        var supported = false;
        try {
            supported = !!HlsCtor.isSupported();
        } catch (err) {
            supported = false;
        }
        if (!supported) {
            return false;
        }
        if (typeof source === "string" && source.slice(0, 5) === "blob:") {
            return false;
        }
        return true;
    }

    function revokeObjectUrl(url) {
        if (typeof url !== "string" || url.slice(0, 5) !== "blob:") {
            return;
        }
        try {
            if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
                URL.revokeObjectURL(url);
            }
        } catch (err) {
            console.warn("[GridCast] URL.revokeObjectURL failed:", url, err);
        }
    }

    function safePlay(video) {
        try {
            var result = video.play();
            if (result && typeof result.catch === "function") {
                result.catch(function (err) {
                    // Autoplay policies / not-yet-ready media can reject; the
                    // user can press play via the native controls.
                    console.debug("[GridCast] video.play() not fulfilled:", err && err.name ? err.name : err);
                });
            }
        } catch (err) {
            console.warn("[GridCast] video.play() threw:", err);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Cell state                                                          */
    /* ------------------------------------------------------------------ */

    function createCellState(videoId, video) {
        return {
            videoId: videoId,
            video: video,
            /** Monotonic generation; stale async callbacks compare against it. */
            token: 0,
            /** idle | loading | ready | error */
            status: "idle",
            /** Active Hls instance (or null). */
            hls: null,
            /** Named handlers registered on the Hls emitter (for explicit off). */
            hlsHandlers: null,
            /** Named listeners registered directly on the <video>. */
            nativeHandlers: [],
            /** Descriptor of the attempt currently bound: {source, mode, objectUrl, ownsObjectUrl, reason}. */
            active: null,
            /** Descriptor of the last successfully loaded source (rollback target). */
            committed: null,
            lastError: null
        };
    }

    function getCellState(videoId) {
        var state = cellStates.get(videoId);
        if (!state) {
            var video = document.getElementById(videoId);
            if (!video) {
                throw new Error("[GridCast] Video element #" + videoId + " not found");
            }
            state = createCellState(videoId, video);
            cellStates.set(videoId, state);
        }
        return state;
    }

    function emitCellEvent(state, type, extra) {
        var detail = {
            videoId: state.videoId,
            type: type,
            status: state.status,
            token: state.token,
            source: state.active ? state.active.source : null,
            committedSource: state.committed ? state.committed.source : null
        };
        if (extra) {
            Object.keys(extra).forEach(function (key) {
                detail[key] = extra[key];
            });
        }
        try {
            document.dispatchEvent(new CustomEvent(CELL_EVENT, { detail: detail }));
        } catch (err) {
            /* CustomEvent unavailable or document gone */
        }
        try {
            state.video.dispatchEvent(new CustomEvent(CELL_EVENT, { detail: detail }));
        } catch (err) {
            /* ignore */
        }
    }

    /**
     * Release every runtime resource owned by the current binding:
     * HLS instance + its handlers, direct video listeners, media element.
     * Object URLs are NOT revoked here — ownership/revocation is decided by
     * the commit/clear paths so a failed new source can roll back to the
     * previous (still-valid) object URL.
     */
    function teardownRuntime(state) {
        var video = state.video;

        if (state.hls) {
            var hls = state.hls;
            var handlers = state.hlsHandlers;
            var HlsCtor = getHlsCtor();
            try {
                if (handlers && typeof hls.off === "function") {
                    if (handlers.manifest) {
                        hls.off(hlsEventName(HlsCtor, "MANIFEST_PARSED", "MANIFEST_PARSED"), handlers.manifest);
                    }
                    if (handlers.error) {
                        hls.off(hlsEventName(HlsCtor, "ERROR", "ERROR"), handlers.error);
                    }
                }
            } catch (err) {
                console.warn("[GridCast] removing HLS listeners failed for " + state.videoId + ":", err);
            }
            try {
                if (typeof hls.destroy === "function") {
                    hls.destroy();
                } else if (typeof hls.destroyAll === "function") {
                    hls.destroyAll();
                }
            } catch (err) {
                console.warn("[GridCast] HLS destroy failed for " + state.videoId + ":", err);
            }
            state.hls = null;
            state.hlsHandlers = null;
        }

        state.nativeHandlers.forEach(function (entry) {
            try {
                video.removeEventListener(entry.type, entry.handler);
            } catch (err) {
                /* listener already gone */
            }
        });
        state.nativeHandlers = [];

        try {
            video.pause();
        } catch (err) {
            /* ignore */
        }
        try {
            video.removeAttribute("src");
        } catch (err) {
            /* ignore */
        }
        try {
            video.load();
        } catch (err) {
            /* ignore */
        }
    }

    /* ------------------------------------------------------------------ */
    /* The one unified source-switch pipeline                              */
    /* ------------------------------------------------------------------ */

    /**
     * Load `source` into the cell identified by `videoId`.
     *
     * @param {string} videoId  e.g. "video1"
     * @param {string} source   URL / m3u8 / blob: object URL
     * @param {object} [options]
     *   - reason: "modal" | "playlist" | "startup" | "rollback"
     *   - objectUrl: the blob URL backing `source` (when source is a File URL)
     *   - ownsObjectUrl: true when the cell owns the blob URL and may revoke it
     *   - mode: forced "hls" | "native" (otherwise auto-detected)
     * @returns {Promise<{ok:true,videoId:string,source:string,mode:string}>}
     *          resolves once the source has successfully committed;
     *          rejects with {source, rolledBackTo} on failure after rollback.
     */
    function loadSource(videoId, source, options) {
        options = options || {};
        var state;
        try {
            state = getCellState(videoId);
        } catch (err) {
            return Promise.reject(err);
        }

        if (source === null || source === undefined || String(source).length === 0) {
            return Promise.reject(new Error("[GridCast] Empty source for " + videoId));
        }
        source = String(source);

        // New generation: anything async from a previous binding is now stale.
        var token = ++state.token;
        var HlsCtor = getHlsCtor();
        var mode = options.mode || (shouldUseHls(source, HlsCtor) ? "hls" : "native");
        var objectUrl = options.objectUrl || (source.slice(0, 5) === "blob:" ? source : null);
        var attempt = {
            source: source,
            mode: mode,
            objectUrl: objectUrl,
            ownsObjectUrl: !!options.ownsObjectUrl,
            reason: options.reason || "switch"
        };

        state.active = attempt;
        state.status = "loading";
        state.lastError = null;

        var promise = new Promise(function (resolve, reject) {
            // Closure-local settlement for THIS generation; rollback starts a
            // nested loadSource call which must not steal these resolvers.
            attempt._resolve = resolve;
            attempt._reject = reject;
        });
        state.loadPromise = promise;

        emitCellEvent(state, "loading", { reason: attempt.reason, mode: mode });
        console.log("[GridCast] " + videoId + " switch -> " + source + " (" + mode + ", token " + token + ")");

        // THE core rule: release the previous HLS instance + listeners + media
        // BEFORE binding the new source, for every entry point.
        teardownRuntime(state);

        var settled = false;

        function commitSuccess() {
            if (token !== state.token || settled) {
                return; // stale generation or already settled
            }
            settled = true;

            var previousCommitted = state.committed;
            state.committed = attempt;
            state.active = attempt;
            state.status = "ready";
            state.lastError = null;

            // Release the previous cell-owned object URL only now that the new
            // source has proven loadable (rollback still needed the old URL
            // until this point). Playlist-owned URLs stay owned by the item.
            if (previousCommitted &&
                previousCommitted.ownsObjectUrl &&
                previousCommitted.objectUrl &&
                previousCommitted.objectUrl !== attempt.objectUrl) {
                revokeObjectUrl(previousCommitted.objectUrl);
            }

            // Persist ONLY the last successfully loaded source.
            storageSet(lastPlayedKey(videoId), attempt.source);

            emitCellEvent(state, "ready", { mode: attempt.mode });
            console.log("[GridCast] " + videoId + " committed: " + attempt.source);
            safePlay(state.video);

            if (attempt._resolve) {
                attempt._resolve({ ok: true, videoId: videoId, source: attempt.source, mode: attempt.mode });
            }
        }

        function handleFailure(error) {
            if (token !== state.token || settled) {
                return; // a newer switch superseded this attempt
            }
            settled = true;
            state.status = "error";
            state.lastError = error || null;
            emitCellEvent(state, "error", {
                error: error && error.message ? error.message : String(error)
            });
            console.error("[GridCast] " + videoId + " failed to load " + attempt.source + ":", error);

            // A failed cell-owned file URL is no longer referenced by anything
            // (the modal handed ownership to this load).
            if (attempt.ownsObjectUrl && attempt.objectUrl) {
                var committedUrl = state.committed && state.committed.objectUrl;
                if (committedUrl !== attempt.objectUrl) {
                    revokeObjectUrl(attempt.objectUrl);
                }
            }

            var previous = state.committed;
            if (previous && previous.source !== attempt.source) {
                // Keep the cell's last playable state: re-bind the previous
                // committed source through the SAME pipeline. We deliberately
                // do not write the failed source to lastPlayed.
                console.warn("[GridCast] " + videoId + " rolling back to " + previous.source);
                emitCellEvent(state, "rollback-start", { rolledBackTo: previous.source });
                loadSource(videoId, previous.source, {
                    reason: "rollback",
                    mode: previous.mode,
                    objectUrl: previous.objectUrl,
                    ownsObjectUrl: !!previous.ownsObjectUrl
                }).then(function (result) {
                    emitCellEvent(state, "rollback-complete", { rolledBackTo: previous.source });
                    if (attempt._reject) {
                        attempt._reject({
                            ok: false,
                            videoId: videoId,
                            source: attempt.source,
                            error: error,
                            rolledBackTo: result.source
                        });
                    }
                }).catch(function (rollbackError) {
                    // Even rollback failed: release the failed runtime and
                    // reset the cell; no stale source is persisted.
                    teardownRuntime(state);
                    state.active = null;
                    state.committed = null;
                    state.status = "error";
                    emitCellEvent(state, "rollback-failed", { error: String(rollbackError) });
                    if (attempt._reject) {
                        attempt._reject({
                            ok: false,
                            videoId: videoId,
                            source: attempt.source,
                            error: error,
                            rolledBackTo: null,
                            rollbackError: rollbackError
                        });
                    }
                });
            } else {
                // No previous playable source to restore: release the failed
                // runtime so no HLS instance/listener leaks, then go idle.
                teardownRuntime(state);
                state.active = null;
                if (!previous) {
                    state.committed = null;
                }
                state.status = "error";
                if (attempt._reject) {
                    attempt._reject({
                        ok: false,
                        videoId: videoId,
                        source: attempt.source,
                        error: error,
                        rolledBackTo: null
                    });
                }
            }
        }

        /* ---- Bind according to resolved mode ------------------------- */

        if (mode === "hls") {
            var hls;
            try {
                if (!HlsCtor) {
                    throw new Error("HLS runtime unavailable");
                }
                hls = new HlsCtor();
                state.hls = hls;

                var manifestHandler = function () {
                    commitSuccess();
                };
                var errorHandler = function (event, data) {
                    if (token !== state.token) {
                        // Stale instance callback (e.g. old stream erroring after
                        // the cell was switched) — never touch current state.
                        return;
                    }
                    // hls.js signals fatal failures via data.fatal.  A mock /
                    // simplified simulation may emit ERROR without the flag
                    // before manifest parsing, which also means this source
                    // never became playable -> treat it as a load failure.
                    var fatal = !data || data.fatal !== false;
                    var beforeCommit = state.status !== "ready";
                    if (data && data.fatal === true || (beforeCommit && fatal)) {
                        handleFailure(data || new Error("HLS error for " + attempt.source));
                    } else {
                        console.warn("[GridCast] non-fatal HLS error for " + videoId + ":", data);
                    }
                };
                state.hlsHandlers = { manifest: manifestHandler, error: errorHandler };

                // Register handlers BEFORE loading so synchronous mock events
                // are not missed.
                hls.on(hlsEventName(HlsCtor, "MANIFEST_PARSED", "MANIFEST_PARSED"), manifestHandler);
                hls.on(hlsEventName(HlsCtor, "ERROR", "ERROR"), errorHandler);

                if (typeof hls.loadSource === "function") {
                    hls.loadSource(source);
                }
                if (typeof hls.attachMedia === "function") {
                    hls.attachMedia(state.video);
                } else if (typeof hls.attach === "function") {
                    hls.attach(state.video);
                }
            } catch (err) {
                // Construction/binding threw synchronously -> failure + rollback.
                handleFailure(err);
            }
        } else {
            // Native <video> path: direct URL (MP4 / blob file / native HLS).
            var onLoadedMetadata = function () {
                commitSuccess();
            };
            var onVideoError = function () {
                var mediaError = state.video.error;
                var err = new Error(
                    "Video element error" +
                    (mediaError && mediaError.code ? " (code " + mediaError.code + ")" : "") +
                    " for " + attempt.source
                );
                handleFailure(err);
            };
            state.nativeHandlers.push(
                { type: "loadedmetadata", handler: onLoadedMetadata },
                { type: "error", handler: onVideoError }
            );
            state.video.addEventListener("loadedmetadata", onLoadedMetadata);
            state.video.addEventListener("error", onVideoError);

            try {
                state.video.src = source;
                state.video.load();
            } catch (err) {
                handleFailure(err);
            }
        }

        return promise;
    }

    /**
     * Load a local File (from <input type=file>): create a cell-owned object
     * URL and feed it through the unified pipeline.
     */
    function loadFile(videoId, file, options) {
        options = options || {};
        if (!file) {
            return Promise.reject(new Error("[GridCast] No file provided for " + videoId));
        }
        var objectUrl;
        try {
            objectUrl = URL.createObjectURL(file);
        } catch (err) {
            return Promise.reject(err);
        }
        return loadSource(videoId, objectUrl, {
            reason: options.reason || "modal-file",
            objectUrl: objectUrl,
            ownsObjectUrl: true,
            mode: "native"
        });
    }

    /**
     * Fully reset a cell (Remove Video): stop playback, destroy HLS, drop
     * listeners and revoke object URLs owned by the cell.
     */
    function clearCell(videoId) {
        var state = cellStates.get(videoId);
        if (!state) {
            var video = document.getElementById(videoId);
            if (video) {
                try {
                    video.pause();
                    video.removeAttribute("src");
                    video.load();
                } catch (err) {
                    /* ignore */
                }
            }
            return;
        }

        // Invalidate any in-flight load callbacks.
        state.token += 1;

        var urlsToRevoke = [];
        [state.active, state.committed].forEach(function (descriptor) {
            if (descriptor && descriptor.ownsObjectUrl && descriptor.objectUrl) {
                urlsToRevoke.push(descriptor.objectUrl);
            }
        });

        teardownRuntime(state);

        urlsToRevoke.forEach(revokeObjectUrl);

        state.active = null;
        state.committed = null;
        state.status = "idle";
        state.lastError = null;
        emitCellEvent(state, "cleared");
        console.log("[GridCast] " + videoId + " cleared; object URLs revoked:", urlsToRevoke.length);
    }

    /* ------------------------------------------------------------------ */
    /* Test / automation hooks                                             */
    /* ------------------------------------------------------------------ */

    function snapshotState(videoId) {
        var state = cellStates.get(videoId);
        if (!state) {
            return { videoId: videoId, exists: !!document.getElementById(videoId), status: "idle", token: 0 };
        }
        return {
            videoId: videoId,
            status: state.status,
            token: state.token,
            hasHls: !!state.hls,
            activeSource: state.active ? state.active.source : null,
            activeMode: state.active ? state.active.mode : null,
            committedSource: state.committed ? state.committed.source : null,
            committedMode: state.committed ? state.committed.mode : null,
            ownsObjectUrl: !!(state.committed && state.committed.ownsObjectUrl),
            lastError: state.lastError ? String(state.lastError.message || state.lastError) : null,
            persistedSource: storageGet(lastPlayedKey(videoId))
        };
    }

    function waitForPredicate(videoId, predicate, timeoutMs) {
        timeoutMs = typeof timeoutMs === "number" ? timeoutMs : 10000;
        return new Promise(function (resolve, reject) {
            var started = Date.now();
            var timer = setInterval(function () {
                var snap = snapshotState(videoId);
                var ok = false;
                try {
                    ok = !!predicate(snap);
                } catch (err) {
                    ok = false;
                }
                if (ok) {
                    clearInterval(timer);
                    resolve(snap);
                } else if (Date.now() - started > timeoutMs) {
                    clearInterval(timer);
                    reject(new Error("[GridCast] waitForPredicate timed out for " + videoId + " (last: " + JSON.stringify(snap) + ")"));
                }
            }, 20);
        });
    }

    var GridCastPlayer = {
        loadSource: loadSource,
        loadFile: loadFile,
        clearCell: clearCell,
        getState: snapshotState,
        getAllStates: function () {
            var all = {};
            VIDEO_IDS.forEach(function (id) {
                all[id] = snapshotState(id);
            });
            return all;
        },
        waitForCommitted: function (videoId, source, timeoutMs) {
            return waitForPredicate(videoId, function (snap) {
                return snap.status === "ready" &&
                    (!source || snap.committedSource === source) &&
                    snap.persistedSource === (source || snap.persistedSource);
            }, timeoutMs);
        },
        waitForError: function (videoId, timeoutMs) {
            return waitForPredicate(videoId, function (snap) {
                return snap.status === "error";
            }, timeoutMs);
        },
        collectLastPlayed: collectLastPlayed,
        keys: {
            lastPlayed: lastPlayedKey,
            sourceScratch: sourceScratchKey
        },
        EVENT_NAME: CELL_EVENT
    };

    /* ------------------------------------------------------------------ */
    /* Modal / playlist UI wiring (keeps the existing markup & buttons)    */
    /* ------------------------------------------------------------------ */

    function closeAllModals() {
        try {
            var modals = document.querySelectorAll(".modal");
            Array.prototype.forEach.call(modals, function (modal) {
                modal.style.display = "none";
            });
        } catch (err) {
            console.error("[GridCast] closeModal failed:", err);
        }
    }

    function resetFileInput(inputId) {
        try {
            var old = document.getElementById(inputId);
            if (!old || !old.parentNode) {
                return;
            }
            var fresh = document.createElement("input");
            fresh.type = "file";
            fresh.id = inputId;
            fresh.accept = "video/*";
            old.parentNode.replaceChild(fresh, old);
        } catch (err) {
            console.warn("[GridCast] resetFileInput failed:", inputId, err);
        }
    }

    function openLoadStreamModal(videoId) {
        try {
            var modal = document.getElementById("urlModal");
            if (!modal) {
                console.error("[GridCast] urlModal not found");
                return;
            }
            modal.style.display = "block";
            modal.style.position = "absolute";
            modal.style.top = "50%";
            modal.style.left = "50%";
            modal.style.transform = "translate(-50%, -50%)";
            modal.style.width = "400px";
            modal.style.height = "400px";
            modal.style.padding = "20px";
            modal.style.boxShadow = "0 4px 8px rgba(0, 0, 0, 0.1)";
            modal.style.borderRadius = "8px";
            modal.style.backgroundColor = "#fff";
            modal.dataset.videoId = videoId;

            // Prefill from the same modal-scratch field the original app used
            // (written when the backdrop is dismissed).
            var urlInput = document.getElementById("streamUrl");
            var scratch = storageGet(sourceScratchKey(videoId));
            if (urlInput) {
                urlInput.value = scratch || "";
            }
            resetFileInput("videoFile");
            console.log("[GridCast] Load Stream modal opened for", videoId);
        } catch (err) {
            console.error("[GridCast] Error opening load stream modal:", err);
        }
    }

    function openAddToPlaylistModal(videoId) {
        try {
            var modal = document.getElementById("addToPlaylistModal");
            if (!modal) {
                console.error("[GridCast] addToPlaylistModal not found");
                return;
            }
            modal.style.display = "block";
            modal.dataset.videoId = videoId;
            var urlInput = document.getElementById("addPlaylistUrl");
            if (urlInput) {
                urlInput.value = "";
            }
            resetFileInput("addVideoFile");
            console.log("[GridCast] Add to Playlist modal opened for", videoId);
        } catch (err) {
            console.error("[GridCast] Error opening add-to-playlist modal:", err);
        }
    }

    /**
     * Modal "Load" button: read URL/file and enter the unified pipeline.
     * The modal closes immediately (original UX); settlement is observable via
     * the returned promise / GridCast events and state hooks.
     */
    function handleLoadStreamOrFile() {
        try {
            var modal = document.getElementById("urlModal");
            var videoId = modal ? modal.dataset.videoId : null;
            if (!videoId) {
                console.error("[GridCast] No videoId in urlModal dataset");
                return Promise.reject(new Error("No target cell (openLoadStreamModal first)"));
            }

            var urlInput = document.getElementById("streamUrl");
            var fileInput = document.getElementById("videoFile");
            var url = urlInput ? (urlInput.value || "").trim() : "";
            var file = fileInput && fileInput.files && fileInput.files.length > 0 ? fileInput.files[0] : null;

            var loadPromise;
            if (url) {
                loadPromise = loadSource(videoId, url, { reason: "modal" });
            } else if (file) {
                loadPromise = loadFile(videoId, file, { reason: "modal-file" });
            } else {
                console.warn("[GridCast] No stream URL or file selected");
                closeAllModals();
                return Promise.resolve({ ok: false, reason: "empty" });
            }

            closeAllModals();
            // The inline onclick ignores the returned promise; attach a handler
            // so a failed load (already rolled back) does not surface as an
            // unhandled rejection. Callers may still await the same promise.
            loadPromise.catch(function (err) {
                console.warn("[GridCast] Modal load did not commit (rollback applied):", err && err.message ? err.message : err);
            });
            return loadPromise;
        } catch (err) {
            console.error("[GridCast] Error loading stream or file:", err);
            return Promise.reject(err);
        }
    }

    function createPlaylistItem(videoId, entry) {
        var playlist = document.getElementById("playlist-" + videoId);
        if (!playlist) {
            console.warn("[GridCast] Playlist container for", videoId, "not found");
            return null;
        }

        var item = document.createElement("div");
        item.className = "playlist-item";
        item.textContent = entry.label || entry.source;
        item.dataset.src = entry.source;
        if (entry.label) {
            item.dataset.label = entry.label;
        }

        item.addEventListener("click", function () {
            var siblings = playlist.querySelectorAll(".playlist-item.active");
            Array.prototype.forEach.call(siblings, function (el) {
                el.classList.remove("active");
            });
            item.classList.add("active");

            // Playlist-owned blob URLs (local files added through the
            // Add-to-Playlist modal) stay alive because the item keeps
            // referencing them; URL sources are persisted on successful commit.
            loadSource(videoId, entry.source, {
                reason: "playlist",
                ownsObjectUrl: false
            }).catch(function (err) {
                console.error("[GridCast] Playlist switch failed for", videoId, err);
            });
        });

        playlist.appendChild(item);
        return item;
    }

    /**
     * Add-to-Playlist modal "Add" button.
     */
    function handleAddToPlaylist() {
        try {
            var modal = document.getElementById("addToPlaylistModal");
            var videoId = modal ? modal.dataset.videoId : (window.targetVideoId || null);
            if (!videoId) {
                console.error("[GridCast] No videoId for add-to-playlist");
                return;
            }

            var urlInput = document.getElementById("addPlaylistUrl");
            var fileInput = document.getElementById("addVideoFile");
            var url = urlInput ? (urlInput.value || "").trim() : "";
            var file = fileInput && fileInput.files && fileInput.files.length > 0 ? fileInput.files[0] : null;

            var entry;
            if (url) {
                entry = { source: url, label: url };
            } else if (file) {
                var objectUrl = URL.createObjectURL(file);
                entry = { source: objectUrl, label: file.name };
            } else {
                console.warn("[GridCast] No stream URL or file selected for playlist");
                return;
            }

            var item = createPlaylistItem(videoId, entry);
            closeAllModals();
            console.log("[GridCast] Added to playlist for", videoId, ":", entry.label);
            return item;
        } catch (err) {
            console.error("[GridCast] Error adding to playlist:", err);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Repeat / Remove controls (same globals as the original markup)      */
    /* ------------------------------------------------------------------ */

    function toggleRepeatMode(videoId) {
        try {
            var video = document.getElementById(videoId);
            var button = document.getElementById("repeat-" + videoId);
            if (!video || !button) {
                console.error("[GridCast] Repeat control elements missing for", videoId);
                return;
            }
            if (video.loop) {
                video.loop = false;
                button.textContent = "Repeat: Off";
            } else {
                video.loop = true;
                button.textContent = "Repeat: On";
            }
            console.log("[GridCast] Repeat mode toggled for", videoId, "loop:", video.loop);
        } catch (err) {
            console.error("[GridCast] Error toggling repeat mode:", err);
        }
    }

    function removeVideo(videoId) {
        try {
            clearCell(videoId);
            // Keep the original behaviour of also clearing the element source
            // for callers that bypassed the state registry.
            var video = document.getElementById(videoId);
            if (video) {
                video.pause();
                video.removeAttribute("src");
                video.load();
            }
        } catch (err) {
            console.error("[GridCast] Error removing video:", err);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Startup restore — independent entry, SAME pipeline                  */
    /* ------------------------------------------------------------------ */

    function restoreLastPlayed() {
        var lastPlayed = collectLastPlayed();
        Object.keys(lastPlayed).forEach(function (videoId) {
            var source = lastPlayed[videoId];
            // Fire-and-forget; failures roll back to whatever is committed
            // (nothing on a fresh start) and are logged.
            loadSource(videoId, source, { reason: "startup" }).catch(function (err) {
                console.error("[GridCast] Startup restore failed for", videoId, err);
            });
        });
        console.log("[GridCast] Startup restore requested for:", lastPlayed);
    }

    /* ------------------------------------------------------------------ */
    /* Bootstrap                                                           */
    /* ------------------------------------------------------------------ */

    function init() {
        // Globals used by the inline onclick handlers in index.html.
        window.openLoadStreamModal = openLoadStreamModal;
        window.openAddToPlaylistModal = openAddToPlaylistModal;
        window.toggleRepeatMode = toggleRepeatMode;
        window.removeVideo = removeVideo;

        // `window.api` keeps the exact method surface used by index.html and
        // by automation. In the Electron build the preload also exposes a
        // bridge under the same name; this page-world implementation is the
        // one exercised by the markup and by browser-based acceptance runs.
        window.api = {
            loadStreamOrFile: function () {
                return handleLoadStreamOrFile();
            },
            addToPlaylist: function () {
                return handleAddToPlaylist();
            },
            saveLastPlayed: function (videoId, source) {
                return storageSet(lastPlayedKey(videoId), source);
            },
            getLastPlayed: function () {
                return Promise.resolve(collectLastPlayed());
            },
            closeModal: function () {
                closeAllModals();
            },
            // Same control surface as the preload bridge / inline handlers.
            openLoadStreamModal: function (videoId) {
                openLoadStreamModal(videoId);
            },
            openAddToPlaylistModal: function (videoId) {
                openAddToPlaylistModal(videoId);
            },
            toggleRepeatMode: function (videoId) {
                toggleRepeatMode(videoId);
            },
            removeVideo: function (videoId) {
                removeVideo(videoId);
            }
        };

        // Automation / verification handle.
        window.GridCast = GridCastPlayer;

        // Delegate clicks for the per-cell "Add to Playlist" buttons (the
        // markup carries data-video-id but no inline handler) and for clicks
        // on a modal backdrop.
        document.addEventListener("click", function (event) {
            try {
                var addButton = event.target.closest ? event.target.closest(".add-to-playlist") : null;
                if (addButton) {
                    var addVideoId = addButton.getAttribute("data-video-id");
                    if (addVideoId) {
                        openAddToPlaylistModal(addVideoId);
                    }
                    return;
                }

                var modals = document.querySelectorAll(".modal");
                Array.prototype.forEach.call(modals, function (modal) {
                    if (event.target === modal) {
                        var videoId = modal.dataset.videoId;
                        if (modal.id === "urlModal" && videoId) {
                            // Preserve the original scratch-save behaviour, but
                            // store the logical source rather than video.src
                            // (which is an internal MSE blob for HLS).
                            var state = cellStates.get(videoId);
                            var logical = state && state.committed ? state.committed.source : null;
                            if (logical) {
                                storageSet(sourceScratchKey(videoId), logical);
                            }
                        }
                        modal.style.display = "none";
                    }
                });
            } catch (err) {
                console.error("[GridCast] document click handler error:", err);
            }
        });

        // Restore the last successfully played sources through the unified
        // pipeline (separate entry from the modal, identical lifecycle).
        restoreLastPlayed();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
