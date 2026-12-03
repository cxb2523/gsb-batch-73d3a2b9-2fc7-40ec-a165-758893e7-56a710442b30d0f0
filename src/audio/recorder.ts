import { getUserMedia } from '../util/device';

declare const MediaRecorder: any;

/**
 * Lifecycle of a single Recorder instance.
 *
 * The instance is reused across recording sessions (the page keeps one
 * Recorder), but every `start()` opens a fresh session: a fresh
 * MediaStream, a fresh MediaRecorder and a fresh chunk list.  All event
 * handlers are bound to that session and ignore events belonging to a
 * superseded session, so a late `dataavailable` / `stop` event from a
 * cancelled recording can never leak data into the next one.
 */
export type RecorderState = 'idle' | 'starting' | 'recording' | 'stopping';

let recorderSessionSeq = 0;

interface RecorderEventListener {
    type: string;
    listener: EventListenerOrEventListenerObject;
}

export class Recorder {

    protected _mediaRecorder: any = null;
    protected _audioChunks: Blob[] = [];
    protected _stream: MediaStream | null = null;
    protected _state: RecorderState = 'idle';

    /** Id of the session that currently owns the instance; 0 means idle. */
    protected _sessionId: number = 0;

    protected _startPromise: Promise<void> | null = null;
    protected _stopPromise: Promise<Blob> | null = null;
    protected _stopResolve: ((blob: Blob) => void) | null = null;
    protected _stopReject: ((err: any) => void) | null = null;

    /** All listeners currently attached to `_mediaRecorder`, for cleanup. */
    protected _recorderListeners: RecorderEventListener[] = [];

    constructor() {
        this._audioChunks = [];
    }

    get state(): RecorderState {
        return this._state;
    }

    get sessionId(): number {
        return this._sessionId;
    }

    /**
     * Acquire a microphone stream and start a brand new recording session.
     *
     * Resolves once the MediaRecorder has been created and started (not on
     * the first `dataavailable` event).  Re-entrant calls while a start is
     * in flight reuse the same promise; calls while recording are no-ops.
     */
    start(): Promise<void> {
        if (this._state === 'recording') {
            return Promise.resolve();
        }
        if (this._state === 'starting' && this._startPromise) {
            return this._startPromise;
        }
        if (this._state === 'stopping' && this._stopPromise) {
            // Wait for the previous stop to finish, then start a fresh session.
            return this._stopPromise
                .catch(() => {})
                .then(() => this.start());
        }

        const sessionId = ++recorderSessionSeq;
        this._sessionId = sessionId;
        this._audioChunks = [];
        this._stream = null;
        this._mediaRecorder = null;
        this._recorderListeners = [];
        this._stopPromise = null;
        this._state = 'starting';

        const startPromise = this._startSession(sessionId);
        this._startPromise = startPromise;
        return startPromise;
    }

    protected async _startSession(sessionId: number): Promise<void> {
        let stream: MediaStream;
        try {
            stream = await getUserMedia({
                audio: true,
                video: false
            });
        }
        catch (err) {
            if (this._sessionId === sessionId) {
                this._resetToIdle();
            }
            throw err;
        }

        // The session was cancelled (or superseded) while the permission
        // prompt / getUserMedia was pending.  Release the stream we just
        // acquired and never touch the shared instance state.
        if (this._sessionId !== sessionId) {
            this._stopStreamTracks(stream);
            return;
        }

        this._stream = stream;

        let mediaRecorder: any;
        try {
            mediaRecorder = new MediaRecorder(stream);
        }
        catch (err) {
            this._stopStreamTracks(stream);
            if (this._sessionId === sessionId) {
                this._stream = null;
                this._resetToIdle();
            }
            throw err;
        }

        this._mediaRecorder = mediaRecorder;
        this._attachRecorderEvents(mediaRecorder, sessionId);

        try {
            mediaRecorder.start();
        }
        catch (err) {
            this._detachRecorderEvents(mediaRecorder);
            this._stopStreamTracks(stream);
            if (this._sessionId === sessionId) {
                this._mediaRecorder = null;
                this._stream = null;
                this._resetToIdle();
            }
            throw err;
        }

        if (this._sessionId !== sessionId) {
            // Cancelled in the tiny window around `start()`.
            this._detachRecorderEvents(mediaRecorder);
            this._safeStopRecorder(mediaRecorder);
            this._stopStreamTracks(stream);
            return;
        }

        this._state = 'recording';
    }

    /**
     * Stop the current recording gracefully.
     *
     * Waits for the MediaRecorder `stop` event (so the final
     * `dataavailable` chunk is collected), releases every track of the
     * session's MediaStream and returns the recorded Blob.  The instance is
     * left idle and ready for another `start()`.
     *
     * Concurrent / repeated calls share the same stop promise, so rapid
     * clicks can never stop the same recorder twice.
     */
    stop(): Promise<Blob> {
        if (this._state === 'idle' || !this._mediaRecorder) {
            return Promise.resolve(this.getData());
        }
        if (this._state === 'starting' && this._startPromise) {
            return this._startPromise
                .catch(() => {})
                .then(() => this.stop());
        }
        if (this._state === 'stopping' && this._stopPromise) {
            return this._stopPromise;
        }

        const mediaRecorder = this._mediaRecorder;
        const sessionId = this._sessionId;
        this._state = 'stopping';

        const stopPromise = new Promise<Blob>((resolve, reject) => {
            this._stopResolve = resolve;
            this._stopReject = reject;

            const finish = () => {
                this._detachRecorderEvents(mediaRecorder);
                const blob = this._buildBlob();
                this._stopStreamTracks(this._stream);

                if (this._sessionId === sessionId) {
                    this._mediaRecorder = null;
                    this._stream = null;
                    this._stopPromise = null;
                    this._stopResolve = null;
                    this._stopReject = null;
                    this._resetToIdle();
                }
                resolve(blob);
            };

            const fail = (err: any) => {
                this._detachRecorderEvents(mediaRecorder);
                this._stopStreamTracks(this._stream);
                if (this._sessionId === sessionId) {
                    this._mediaRecorder = null;
                    this._stream = null;
                    this._stopPromise = null;
                    this._stopResolve = null;
                    this._stopReject = null;
                    this._resetToIdle();
                }
                reject(err);
            };

            this._addRecorderListener(mediaRecorder, 'stop', finish);
            this._addRecorderListener(mediaRecorder, 'error', fail);

            try {
                this._safeStopRecorder(mediaRecorder);
            }
            catch (err) {
                fail(err);
            }
        });

        this._stopPromise = stopPromise;
        return stopPromise;
    }

    /**
     * Cancel the current session: detach all recorder events, ask the
     * recorder to stop when possible, release EVERY track of the
     * MediaStream and discard the collected chunks.
     *
     * Resolves once the tracks have been released and the Recorder is back
     * to an idle state that accepts a fresh `start()`.  Safe to call when
     * no session is active and safe to call repeatedly.
     */
    cancel(): Promise<void> {
        const startPromise = this._startPromise;
        const mediaRecorder = this._mediaRecorder;
        const stream = this._stream;
        const pendingStopResolve = this._stopResolve;
        const discardedBlob = this._buildBlob();

        // Invalidate the session first: any event / continuation carrying
        // the old id is ignored from now on.
        this._sessionId = 0;

        if (mediaRecorder) {
            this._detachRecorderEvents(mediaRecorder);
            this._safeStopRecorder(mediaRecorder);
        }
        this._stopStreamTracks(stream);

        // Settle a stop() that was racing with cancel: its awaiter (the
        // state machine) re-checks the session id and discards the result.
        if (pendingStopResolve) {
            this._stopResolve = null;
            this._stopReject = null;
            this._stopPromise = null;
            pendingStopResolve(discardedBlob);
        }

        // Return the instance to an idle, startable state synchronously;
        // all resource release above has already been initiated.
        this._mediaRecorder = null;
        this._stream = null;
        this._audioChunks = [];
        this._recorderListeners = [];
        this._stopResolve = null;
        this._stopReject = null;
        this._stopPromise = null;
        this._startPromise = null;
        this._state = 'idle';

        // A start may still be waiting on getUserMedia.  Its continuation
        // notices the invalidated session and releases the stream itself.
        // The tail only reconciles shared state when no newer session has
        // already taken over.
        const waitForStart = startPromise
            ? startPromise.catch(() => {})
            : Promise.resolve();

        return waitForStart.then(() => {
            if (this._sessionId !== 0) {
                // A fresh session started while cancel was settling.
                return;
            }
            if (this._mediaRecorder && this._mediaRecorder !== mediaRecorder) {
                this._detachRecorderEvents(this._mediaRecorder);
                this._safeStopRecorder(this._mediaRecorder);
                this._stopStreamTracks(this._stream);
            }
            this._mediaRecorder = null;
            this._stream = null;
            this._audioChunks = [];
            this._recorderListeners = [];
            this._state = 'idle';
            return undefined;
        });
    }

    /**
     * Blob of the chunks collected by the most recently finished session.
     * Returns an empty Blob when no data was recorded.
     */
    getData(): Blob {
        return this._buildBlob();
    }

    /** Tracks of the current (or last) session stream, for diagnostics/tests. */
    getTracks(): MediaStreamTrack[] {
        return this._stream ? this._stream.getTracks() : [];
    }

    protected _buildBlob(): Blob {
        return new Blob(this._audioChunks);
    }

    protected _resetToIdle() {
        this._state = 'idle';
        this._sessionId = 0;
        this._startPromise = null;
    }

    protected _attachRecorderEvents(mediaRecorder: any, sessionId: number) {
        const onDataAvailable = (event: any) => {
            // Ignore events from a recorder/session that is no longer current.
            if (this._sessionId !== sessionId) {
                return;
            }
            if (event && event.data) {
                this._audioChunks.push(event.data);
            }
        };
        this._addRecorderListener(
            mediaRecorder, 'dataavailable', onDataAvailable);
    }

    protected _addRecorderListener(
        mediaRecorder: any, type: string, listener: EventListenerOrEventListenerObject) {
        if (!mediaRecorder || typeof mediaRecorder.addEventListener !== 'function') {
            return;
        }
        mediaRecorder.addEventListener(type, listener);
        this._recorderListeners.push({ type, listener });
    }

    protected _detachRecorderEvents(mediaRecorder: any) {
        if (!mediaRecorder || typeof mediaRecorder.removeEventListener !== 'function') {
            this._recorderListeners = [];
            return;
        }
        this._recorderListeners.forEach(({ type, listener }) => {
            try {
                mediaRecorder.removeEventListener(type, listener);
            }
            catch (e) {
                // Listener removal is best-effort during teardown.
            }
        });
        this._recorderListeners = [];
    }

    protected _safeStopRecorder(mediaRecorder: any) {
        try {
            if (mediaRecorder && mediaRecorder.state !== 'inactive'
                && typeof mediaRecorder.stop === 'function') {
                mediaRecorder.stop();
            }
        }
        catch (e) {
            // Already stopping/inactive: nothing to do.
        }
    }

    protected _stopStreamTracks(stream: MediaStream | null) {
        if (!stream || typeof stream.getTracks !== 'function') {
            return;
        }
        const tracks = stream.getTracks() || [];
        tracks.forEach(track => {
            try {
                if (track && typeof track.stop === 'function') {
                    track.stop();
                }
            }
            catch (e) {
                // Track may already be ended.
            }
        });
    }

}
