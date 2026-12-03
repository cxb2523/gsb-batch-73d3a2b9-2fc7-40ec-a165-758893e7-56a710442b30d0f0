import { Recorder } from '../audio/recorder';
import { DataProcessor } from '../audio/dataProcessor';
import { logEvent } from '../util/env';

/**
 * High-level phase of the recording chain.
 *
 * - idle      : initial page, only the record button and the initial
 *               ring waveform are visible.
 * - starting  : a new session was requested; microphone acquisition /
 *               MediaRecorder creation is still in flight.
 * - recording : the MediaRecorder is actively recording; stop + cancel
 *               are the only visible actions.
 * - parsing   : stop was pressed; the audio is being decoded and the
 *               waveform is being computed.  Cancel is still available so
 *               the user can abandon the in-flight result.
 * - success   : the current session's waveform is painted and the download
 *               button is available (together with record for the next
 *               take).
 * - failed    : a session could not start or be parsed; the page has been
 *               restored to the initial look and initial buttons.
 */
export type RecordingState =
    'idle' | 'starting' | 'recording' | 'parsing' | 'success' | 'failed';

export interface RecordingButtonVisibility {
    record: boolean;
    stop: boolean;
    cancel: boolean;
    download: boolean;
}

/**
 * The UI surface the state machine drives.  The browser page provides an
 * adapter over SketchPainter + GuiManager + the four Button instances;
 * tests provide a tiny recording fake.  Keeping this interface free of DOM
 * types makes the whole chain locally simulable.
 */
export interface RecordingView {
    /** Restore the initial ring waveform + title (cancel / failure / init). */
    showInitial(): void;
    /** Show the "recording" placeholder while a session is live. */
    showLoading(): void;
    /** Paint the finished ring waveform for the current session. */
    showWaveform(data: number[], text: string): void;
    /** Declaratively reconcile the visible button set for a state. */
    setButtons(visibility: RecordingButtonVisibility): void;
    /** Export the current canvas as an image (the existing download flow). */
    exportImage?(): void;
}

export const BUTTON_VISIBILITY: Record<RecordingState, RecordingButtonVisibility> = {
    idle: { record: true, stop: false, cancel: false, download: false },
    starting: { record: false, stop: true, cancel: true, download: false },
    recording: { record: false, stop: true, cancel: true, download: false },
    parsing: { record: false, stop: false, cancel: true, download: false },
    success: { record: true, stop: false, cancel: false, download: true },
    failed: { record: true, stop: false, cancel: false, download: false }
};

export interface RecordingStateMachineOptions {
    recorder: Recorder;
    dataProcessor: DataProcessor;
    view: RecordingView;
    /** Called after every state transition (useful for tests/telemetry). */
    onChange?: (state: RecordingState, sessionId: number) => void;
}

/**
 * Re-entrant recording state machine.
 *
 * Every `start()` mints a fresh monotonic session id.  Each asynchronous
 * continuation (recorder start, recorder stop, FileReader/decode, waveform
 * painting) captures that id and only applies its result when the id is
 * still the active session AND the machine is in the expected phase.  A
 * cancel, a failure or a newer session invalidates the old id, so late
 * results are dropped instead of painting over the initial canvas or
 * adding stale buttons.
 *
 * Button visibility is derived solely from the current state through
 * `RecordingView.setButtons`, so rapid clicks can never duplicate buttons
 * or leave a stale one on screen.
 */
export class RecordingStateMachine {

    protected _state: RecordingState = 'idle';
    protected _sessionSeq = 0;
    protected _sessionId = 0;

    protected readonly recorder: Recorder;
    protected readonly dataProcessor: DataProcessor;
    protected readonly view: RecordingView;
    protected readonly onChange?: (state: RecordingState, sessionId: number) => void;

    constructor(options: RecordingStateMachineOptions) {
        this.recorder = options.recorder;
        this.dataProcessor = options.dataProcessor;
        this.view = options.view;
        this.onChange = options.onChange;

        // Establish the initial button set without touching the canvas
        // (the page paints the initial waveform itself before construction).
        this._renderButtons();
        this._emitChange();
    }

    get state(): RecordingState {
        return this._state;
    }

    /** Id of the session currently considered valid; 0 when none is active. */
    get sessionId(): number {
        return this._sessionId;
    }

    /**
     * Start a new recording session.  Valid from the initial, success and
     * failed states; ignored while a session is already active (the UI
     * hides the record button then, and this guards programmatic/double
     * calls).
     */
    start(): Promise<void> {
        if (this._state === 'starting'
            || this._state === 'recording'
            || this._state === 'parsing') {
            return Promise.resolve();
        }

        const sessionId = ++this._sessionSeq;
        this._sessionId = sessionId;
        this._setState('starting');

        logEvent('record', 'start');

        // Canvas immediately shows the recording placeholder and the button
        // group switches to exactly [stop, cancel].
        this.view.showLoading();
        this._renderButtons();

        // Bind the DataProcessor reference to this session's recorder.
        this.dataProcessor.attachRecorder(this.recorder);

        return this.recorder.start()
            .then(() => {
                if (!this._isCurrent(sessionId, 'starting')) {
                    // Cancelled while microphone acquisition was pending.
                    return;
                }
                this._setState('recording');
                this._renderButtons();
            })
            .catch(err => {
                console.log(err);
                if (!this._isCurrent(sessionId, 'starting')) {
                    return;
                }
                this._restoreInitialAfterFailure(sessionId, err);
            });
    }

    /**
     * Request a graceful stop of the active recording and enter parsing.
     * A stop requested while the start is still in flight is treated as a
     * cancel (there is no audio yet to parse).
     */
    stop(): void {
        if (this._state === 'starting') {
            void this.cancel();
            return;
        }
        if (this._state !== 'recording') {
            return;
        }

        const sessionId = this._sessionId;
        logEvent('record', 'stop');

        // Leave the recording phase immediately: stop/cancel policy for the
        // parsing phase is [cancel] only.
        this._setState('parsing');
        this._renderButtons();

        void this._parseSession(sessionId);
    }

    /**
     * Cancel the active (or in-flight/parsing) session.  The canvas and
     * buttons reset synchronously; all later callbacks for this session
     * are discarded.  The recorder releases every track and returns to an
     * idle, startable state; the DataProcessor reference is cleared.
     */
    cancel(): Promise<void> {
        if (this._state !== 'starting'
            && this._state !== 'recording'
            && this._state !== 'parsing') {
            return Promise.resolve();
        }

        logEvent('record', 'cancel');

        // Invalidate before any asynchronous teardown/parse continuation.
        // Suspended parse/start chains capture their own session id and
        // reject themselves via `_isCurrent`.
        this._sessionId = 0;
        this._setState('idle');

        // Immediate, synchronous restoration so a late parse result can
        // never overwrite the initial waveform.
        this.view.showInitial();
        this._renderButtons();

        this.dataProcessor.detachRecorder();

        return this.recorder.cancel()
            .catch(err => {
                console.log(err);
            })
            .then(() => {
                // The session may have been superseded by a brand-new
                // recording while cancel teardown was settling; only touch
                // DataProcessor if it still points at our recorder.
                if (this.dataProcessor.recorder === this.recorder
                    && this._sessionId === 0) {
                    this.dataProcessor.detachRecorder();
                }
            });
    }

    /** Export the waveform of the current successful session. */
    download(): void {
        if (this._state !== 'success' || this._sessionId === 0) {
            return;
        }
        if (typeof this.view.exportImage === 'function') {
            this.view.exportImage();
        }
    }

    /**
     * Run the stop -> decode -> feature -> paint chain for one session.
     * Every await is followed by a session-validity check.
     */
    protected async _parseSession(sessionId: number): Promise<void> {
        try {
            // Recorder.stop() collects the final chunk, waits for the
            // recorder stop event and releases all stream tracks.
            await this.recorder.stop();
            if (!this._isCurrent(sessionId, 'parsing')) {
                return;
            }

            // Make sure the processor references THIS session's recorder.
            this.dataProcessor.attachRecorder(this.recorder);

            const data = await this.dataProcessor.fromRecord(this.recorder);
            if (!this._isCurrent(sessionId, 'parsing')) {
                return;
            }

            const displayData =
                this.dataProcessor.getDisplayTimeDomainData(data, 64);
            if (!this._isCurrent(sessionId, 'parsing')) {
                return;
            }

            this.view.showWaveform(displayData, '点击修改文字');
            if (!this._isCurrent(sessionId, 'parsing')) {
                // A cancel could only interleave at an await boundary; the
                // paint above is synchronous, but keep the guard honest for
                // view implementations that schedule work.
                return;
            }

            // This recorder is stopped and the result belongs to the
            // current session only; release the processor reference.
            this.dataProcessor.detachRecorder();

            this._setState('success');
            this._renderButtons();
        }
        catch (err) {
            console.log(err);
            if (!this._isCurrent(sessionId, 'parsing')) {
                // Cancelled (or superseded) while parsing: UI was already
                // restored by cancel(); do not touch it.
                return;
            }
            this._restoreInitialAfterFailure(sessionId, err);
        }
    }

    protected _restoreInitialAfterFailure(sessionId: number, _err: any): void {
        if (!this._isCurrent(sessionId)) {
            return;
        }
        this.dataProcessor.detachRecorder();
        this._setState('failed');
        this.view.showInitial();
        this._renderButtons();
    }

    /**
     * A session callback is valid only when its id is still the active id
     * and the machine is in one of the expected phases.
     */
    protected _isCurrent(
        sessionId: number,
        ...expectedStates: RecordingState[]
    ): boolean {
        if (this._sessionId !== sessionId) {
            return false;
        }
        if (expectedStates.length > 0
            && expectedStates.indexOf(this._state) === -1) {
            return false;
        }
        return true;
    }

    protected _setState(state: RecordingState): void {
        this._state = state;
        this._emitChange();
    }

    protected _renderButtons(): void {
        this.view.setButtons(BUTTON_VISIBILITY[this._state]);
    }

    protected _emitChange(): void {
        if (typeof this.onChange === 'function') {
            this.onChange(this._state, this._sessionId);
        }
    }

}
