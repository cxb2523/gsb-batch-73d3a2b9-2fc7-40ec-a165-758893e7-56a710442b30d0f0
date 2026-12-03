import Worker from '!worker-loader!./mp3.worker.js';
import AbortError from '../../util/AbortError';

let nextTaskId = 0;
let worker = null;
const pendingTasks = new Map();

function cleanUp() {
	if (worker && !pendingTasks.size) {
		worker.terminate();
		worker = null;
	}
}

function scheduleCleanUp() {
	setTimeout(cleanUp, 5000);
}

function receiveMessage(event) {
	const {
		taskId,
		error,
		blob
	} = event.data;

	const task = pendingTasks.get(taskId);

	// message for a task that was aborted and removed; ignore it
	if (!task) {
		scheduleCleanUp();
		return;
	}

	if (error) {
		task.error = error;
		// if close() is already waiting, fail it; otherwise the error is
		// delivered when/if close() is called
		if (task.reject) {
			pendingTasks.delete(taskId);
			scheduleCleanUp();
			task.reject(error);
		}
		return;
	}

	const progress = blob ? 1 : event.data.progress;
	if (progress && task.onProgress) {
		task.onProgress(progress);
	}

	if (blob) {
		// finished
		if (task.resolve) {
			task.resolve(blob);
		}
		pendingTasks.delete(taskId);
		scheduleCleanUp();
	}
}

export default function EncodeMp3Task(meta, options, onProgress, abortSignal) {
	if (!worker) {
		worker = new Worker();
		worker.onmessage = receiveMessage;
	}

	let encodePromise = null;
	let closed = false;
	let taskAborted = false;
	const taskId = nextTaskId++;
	const queuedChunks = [];
	const task = {
		resolve: null,
		reject: null,
		error: null,
		onProgress
	};
	pendingTasks.set(taskId, task);

	function flushChunks() {
		if (!worker || taskAborted) {
			return;
		}
		const chunks = [];
		const transfers = [];
		while (queuedChunks.length) {
			const chunk = queuedChunks.shift();
			chunk.forEach(a => transfers.push(a.buffer));
			chunks.push(chunk);
			worker.postMessage({
				taskId,
				chunks
			}, transfers);
		}
	}

	function makeAbortPromise() {
		const abortedPromise = Promise.reject(new AbortError('MP3 encoding task aborted'));
		// never surface as an unhandled rejection when the caller has
		// abandoned the export; callers may still await/catch it
		abortedPromise.catch(() => {});
		return abortedPromise;
	}

	this.start = () => {
		if (taskAborted || !worker) {
			return;
		}

		// send at least enough to write header
		worker.postMessage({
			...options,
			meta,
			taskId
		});

		if (abortSignal) {
			if (abortSignal.aborted) {
				this.abort();
			} else {
				abortSignal.addEventListener('abort', this.abort);
			}
		}

		flushChunks();
	};

	this.write = buffer => {
		// writing after abort or close must not throw an uncaught exception
		if (taskAborted || closed) {
			return;
		}

		const channels = [];
		for (let c = 0; c < buffer.numberOfChannels; c++) {
			channels.push(buffer.getChannelData(c));
		}
		// queuedChunks.push(channels.map(a => a.buffer));
		queuedChunks.push(channels);
		flushChunks();
	};

	this.close = () => {
		closed = true;

		// after abort, return a stable rejecting promise instead of throwing
		if (taskAborted) {
			if (!encodePromise) {
				encodePromise = makeAbortPromise();
			}
			return encodePromise;
		}

		if (encodePromise) {
			return encodePromise;
		}
		encodePromise = new Promise((resolve, reject) => {
			task.resolve = resolve;
			task.reject = reject;

			if (task.error) {
				pendingTasks.delete(taskId);
				scheduleCleanUp();
				reject(task.error);
				return;
			}

			if (worker) {
				worker.postMessage({
					taskId,
					command: 'close'
				});
			} else {
				pendingTasks.delete(taskId);
				reject(new Error('MP3 encoder worker is unavailable'));
			}
		});
		// guard against an unhandled rejection if the caller abandoned close()
		encodePromise.catch(() => {});
		return encodePromise;
	};

	this.abort = () => {
		if (taskAborted) {
			return;
		}
		taskAborted = true;
		closed = true;
		queuedChunks.length = 0;

		if (abortSignal) {
			abortSignal.removeEventListener('abort', this.abort);
		}

		// remove from pendingTasks so worker idle cleanup is not blocked
		if (pendingTasks.has(taskId)) {
			pendingTasks.delete(taskId);
			scheduleCleanUp();
		}

		// reject a waiting close() promise so nothing hangs on abort;
		// otherwise prepare one for a close() that comes later
		if (task.reject) {
			task.reject(new AbortError('MP3 encoding task aborted'));
			task.resolve = null;
			task.reject = null;
		} else if (!encodePromise) {
			encodePromise = makeAbortPromise();
		}

		// tell the worker to stop encoding this task
		if (worker) {
			try {
				worker.postMessage({
					taskId,
					command: 'abort'
				});
			} catch (e) {}
		}
	};
}
