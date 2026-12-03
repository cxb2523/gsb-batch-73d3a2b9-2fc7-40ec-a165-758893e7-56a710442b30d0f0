declare const require;
require('md-gum-polyfill');

import { initialAudioData } from './util/audio';

import { Recorder } from './audio/recorder';
import { SketchPainter } from './painters/sketchPainter';
import { DataProcessor } from './audio/dataProcessor';
import { RecordingStateMachine, RecordingView } from './record/recordingStateMachine';

import { RecordButton } from './gui/buttons/recordButton';
import { DownloadButton } from './gui/buttons/download';
import { CancelButton } from './gui/buttons/cancelButton';
import { StopButton } from './gui/buttons/stopButton';
import { Button } from './gui/buttons/button';
import { GuiManager } from './gui/guiManager';
import { mediaRecorderSupported, audioSupported, getUserMediaSupported, logEvent }
    from './util/env';
import { getUserMedia, isWeixin } from './util/device';

const dataProcessor = new DataProcessor();

let painter: SketchPainter;
let recorder: Recorder;

let guiManager: GuiManager;
let machine: RecordingStateMachine;

window.onload = init;


function init() {
    const weixin = isWeixin();

    if (weixin) {
        const hint = document.getElementById('hint');
        hint.innerHTML = '右上角在 Safari 中打开';
        hint.style.display = 'block';
    }

    logEvent('env', 'recorder', mediaRecorderSupported());
    logEvent('env', 'audio', audioSupported());
    logEvent('env', 'media', getUserMediaSupported());

    if (!mediaRecorderSupported() || !audioSupported()
        || !getUserMediaSupported()
    ) {
        location.href = 'not-supported.html';
    }

    getUserMedia({
        audio: true,
        video: false
    })
        .then(stream => {
            // Not record yet, just for permission; release the probe stream.
            stream.getTracks().forEach(track => track.stop());
        })
        .catch(() => {
            // Permission probe failure is handled when the user starts.
        });

    const svg = document.getElementById('main-svg') as any;

    if (window.innerWidth < 400) {
        svg.style['margin-left'] = -window.innerWidth / 2 + 'px';
    }

    painter = new SketchPainter(svg);

    reset();

    // One reusable Recorder for the whole page; every start() opens a new
    // internal session and cancel/stop return it to an idle state.
    recorder = new Recorder();

    if (!weixin) {
        initGUI();
    }
}

function reset() {
    painter.paint(initialAudioData, '');
    painter.paintTitle();
}

function initGUI() {
    const svg = document.getElementById('gui') as any;

    if (window.innerWidth < 400) {
        svg.style['margin-left'] = -window.innerWidth / 2 + 'px';
    }

    guiManager = new GuiManager(svg);

    // Each button class is instantiated at most once; the state machine
    // reconciles their visibility/order declaratively through GuiManager.
    const buttons: {
        record?: RecordButton,
        stop?: StopButton,
        cancel?: CancelButton,
        download?: DownloadButton
    } = {};

    function ensureRecordButton(): RecordButton {
        if (!buttons.record) {
            buttons.record = new RecordButton(svg, guiManager.rc);
            buttons.record.onclick(() => {
                void machine.start();
            });
        }
        return buttons.record;
    }

    function ensureStopButton(): StopButton {
        if (!buttons.stop) {
            buttons.stop = new StopButton(svg, guiManager.rc);
            buttons.stop.onclick(() => {
                machine.stop();
            });
        }
        return buttons.stop;
    }

    function ensureCancelButton(): CancelButton {
        if (!buttons.cancel) {
            buttons.cancel = new CancelButton(svg, guiManager.rc);
            buttons.cancel.onclick(() => {
                void machine.cancel();
            });
        }
        return buttons.cancel;
    }

    function ensureDownloadButton(): DownloadButton {
        if (!buttons.download) {
            buttons.download = new DownloadButton(svg, guiManager.rc);
            buttons.download.onclick(() => {
                machine.download();
            });
        }
        return buttons.download;
    }

    // Adapt the concrete SVG painter + button group to the framework-free
    // state machine view contract.
    const view: RecordingView = {
        showInitial() {
            reset();
        },
        showLoading() {
            painter.paintLoading();
        },
        showWaveform(data: number[], text: string) {
            painter.paint(data, text);
        },
        setButtons(visibility) {
            const next: Button[] = [];
            if (visibility.record) {
                next.push(ensureRecordButton());
            }
            if (visibility.stop) {
                next.push(ensureStopButton());
            }
            if (visibility.cancel) {
                next.push(ensureCancelButton());
            }
            if (visibility.download) {
                next.push(ensureDownloadButton());
            }
            guiManager.setButtons(next);
        },
        exportImage() {
            // Preserve the original export/analytics flow.
            logEvent('action', 'download');
            painter.exportImage();
        }
    };

    machine = new RecordingStateMachine({
        recorder,
        dataProcessor,
        view
    });
}
