import { Recorder } from './recorder';
import { shrinkArray, normalize, trimArray, abs } from '../util/array';
import { getAudioContext, logEvent } from '../util/env';

export class DataProcessor {

    /**
     * Recorder bound to the CURRENT recording session.  The page state
     * machine attaches the live Recorder when a session starts and clears
     * it when the session finishes, is cancelled or fails, so a stopped
     * recorder can never be reused through this reference.
     */
    recorder: Recorder | null;

    constructor() {
        this.recorder = null;
    }

    /** Bind the recorder that owns the active session. */
    attachRecorder(recorder: Recorder): void {
        this.recorder = recorder;
    }

    /** Drop the recorder reference after the session is over. */
    detachRecorder(): void {
        this.recorder = null;
    }

    /** Alias used by the recording flow to make the cleanup explicit. */
    clearRecorder(): void {
        this.recorder = null;
    }

    fromRecord(recorder?: Recorder): Promise<Float32Array> {
        const target = recorder || this.recorder;
        if (!target) {
            return Promise.reject(new Error('No recorder is attached to DataProcessor.'));
        }

        return this.readBlobAsArrayBuffer(target.getData())
            .then(arrayBuffer => {
                return this.fromArrayBuffer(arrayBuffer as ArrayBuffer);
            });
    }

    fromFile(localPath: string): Promise<Float32Array> {
        return new Promise((resolve, reject) => {
            var request = new XMLHttpRequest();
            request.open('GET', localPath, true);
            request.responseType = 'arraybuffer';

            request.onload = () => {
                resolve(request.response);
            };
            request.onerror = err => {
                logEvent('error', 'fromFile', JSON.stringify(err));
                reject(err);
            }
            request.send();
        })
            .then(arrayBuffer => {
                return this.fromArrayBuffer(arrayBuffer as ArrayBuffer);
            });
    }

    fromArrayBuffer(arrayBuffer: ArrayBuffer): Promise<Float32Array> {
        return new Promise((resolve, reject) => {
            const AudioContext = getAudioContext();
            const audioCtx = new AudioContext();
            audioCtx.decodeAudioData(arrayBuffer, buffer => {
                const data = buffer.getChannelData(0);
                resolve(data);
            }, e => {
                console.error(e);
                logEvent('error', 'fromArrayBuffer', JSON.stringify(e));
                reject(e);
            });
        });
    }

    protected readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
        return new Promise((resolve, reject) => {
            const fileReader = new FileReader();
            fileReader.onloadend = () => {
                resolve(fileReader.result as ArrayBuffer);
            };
            fileReader.onerror = err => {
                logEvent('error', 'readBlob', JSON.stringify(err));
                reject(err);
            };
            fileReader.readAsArrayBuffer(blob);
        });
    }

    /**
     * Legacy self-contained recording entry point: creates a fresh Recorder
     * only when none is bound, so a stopped instance is never reused.
     */
    recordStart(): Promise<void> {
        if (!this.recorder) {
            this.recorder = new Recorder();
        }
        return this.recorder.start();
    }

    /** Stop the bound recorder and release the reference afterwards. */
    recordStop(): Promise<Blob | void> {
        const recorder = this.recorder;
        if (!recorder) {
            return Promise.resolve();
        }
        return recorder.stop().then(blob => {
            if (this.recorder === recorder) {
                this.recorder = null;
            }
            return blob;
        });
    }

    /** Cancel the bound recorder (discard data) and release the reference. */
    recordCancel(): Promise<void> {
        const recorder = this.recorder;
        if (!recorder) {
            return Promise.resolve();
        }
        return recorder.cancel().then(() => {
            if (this.recorder === recorder) {
                this.recorder = null;
            }
        });
    }

    getDisplayTimeDomainData(data: Float32Array, barCnt: number): number[] {
        logEvent('data', 'recordDuration', data.length > 1000
            ? 'long' : 'short');
        const arr = Array.prototype.slice.call(data);
        const trimed = trimArray(normalize(abs(arr)), 0.05);
        return normalize(shrinkArray(trimed, barCnt));
    }

}
