'use strict'

var EnvGen = require('../../index');
var createGrapher = require('./grapher');
var EventScheduler = require('./scheduler');
var AutoGateSequencer = require('./auto-gate');

var audioContext = new (window.AudioContext || window.webkitAudioContext)();

// since ConstantSourceNode is not yet widely available
function createConstantNode(audioContext, v) {
  var constantBuffer = audioContext.createBuffer(1, 2, audioContext.sampleRate);
  var constantData = constantBuffer.getChannelData(0);
  constantData[0] = v;
  constantData[1] = v;
  var node = audioContext.createBufferSource();
  node.buffer = constantBuffer;
  node.loop = true;
  node.start();
  return node;
}

// Create nodes
var oscNode = audioContext.createOscillator();
oscNode.frequency.value = 440;
oscNode.type = 'sine';
oscNode.start();

var vcaNode = audioContext.createGain();
vcaNode.gain.value = 0;

var constNode = createConstantNode(audioContext, 1);

var envGainNode = audioContext.createGain();
envGainNode.gain.value = 0;

var grapherNode = createGrapher(audioContext, document.querySelector('#env-graph'), 1024);

// Connect everything up
oscNode.connect(vcaNode);
vcaNode.connect(audioContext.destination);
constNode.connect(envGainNode);
var egen = new EnvGen(audioContext, envGainNode.gain);
envGainNode.connect(grapherNode);
grapherNode.connect(vcaNode.gain); // We have to insert it 'inline' otherwise it seems to get GC'd

// Hook up gate controls (manual gates go straight to the envelope generator)
var gateButtonElem = document.querySelector('#gate-button');
gateButtonElem.addEventListener('mousedown', function(e) {
  e.preventDefault();
  egen.gateOn();
});
gateButtonElem.addEventListener('mouseup', function(e) {
  e.preventDefault();
  egen.gateOff();
});

document.querySelector('#gate-on-button').addEventListener('click', function(e) {
  e.preventDefault();
  egen.gateOn();
});

document.querySelector('#gate-off-button').addEventListener('click', function(e) {
  e.preventDefault();
  egen.gateOff();
});

// ---------------------------------------------------------------------------
// Automatic gating
//
// The EventScheduler provides the look-ahead tick windows; AutoGateSequencer
// owns the interval/duty pattern and submits gate transitions to the EnvGen
// through its coordination API. Parameter changes, mode changes and
// start/stop all reconcile the already-scheduled (but not yet due) gate chain
// via the EnvGen, so gate times stay monotonic and no stale automation
// survives.
// ---------------------------------------------------------------------------
var scheduler = new EventScheduler(audioContext);

var autoGateSpacingElem = document.querySelector('#auto-gate-spacing');
var autoGateDutyElem = document.querySelector('#auto-gate-duty');

function initialSpacing() {
  var v = parseFloat(autoGateSpacingElem.value);
  return (v > 0) ? v : 2.0;
}

function initialDutyPercent() {
  var v = parseFloat(autoGateDutyElem.value);
  return ((v > 0) && (v < 100)) ? (0.01 * v) : 0.5;
}

var autoGate = new AutoGateSequencer({
  audioContext: audioContext,
  env: egen,
  scheduler: scheduler,
  spacing: initialSpacing(),
  duty: initialDutyPercent(),
});

function startAutoGates() {
  // Re-anchors the pattern at audioContext.currentTime and starts the
  // scheduler idempotently; no old cursor/count is reused.
  autoGate.start();
}

function stopAutoGates() {
  // Stops the scheduler (clears its timer) and its stop notification revokes
  // any buffered-but-not-due gates still in the EnvGen.
  autoGate.stop();
}

document.querySelector('#auto-gate-enable').addEventListener('change', function(e) {
  if (e.target.checked) {
    startAutoGates();
  } else {
    stopAutoGates();
  }
});

autoGateSpacingElem.addEventListener('input', function() {
  var v = parseFloat(autoGateSpacingElem.value);
  if (v > 0) {
    // Rearrange the pending chain immediately for the new interval.
    autoGate.setSpacing(v);
  }
});

autoGateDutyElem.addEventListener('input', function() {
  var v = parseFloat(autoGateDutyElem.value);
  if ((v > 0) && (v < 100)) {
    // Rearrange the pending chain immediately for the new duty cycle.
    autoGate.setDutyPercent(v);
  }
});

// Hook up setting controls
var SETTINGS = [
  {name: 'mode', options: [['AD', 'AD'], ['ASR', 'ASR'], ['ADSR', 'ADSR']]},
  {name: 'attackTime', min: 0},
  {name: 'decayTime', min: 0},
  {name: 'sustainLevel', min: 0, max: 1},
  {name: 'releaseTime', min: 0},
];

var settingsElem = document.querySelector('#settings');

function addSetting(setting) {
  var wrapperElem = document.createElement('div');
  wrapperElem.className = 'setting-wrapper';

  var labelElem = document.createElement('label');

  var controlElem;
  if (setting.options) {
    controlElem = document.createElement('select');
    for (var j = 0; j < setting.options.length; j++) {
      var option = setting.options[j];
      var optionElem = document.createElement('option');
      optionElem.value = option[0];
      optionElem.textContent = option[1];
      controlElem.appendChild(optionElem);
    }
  } else {
    controlElem = document.createElement('input');
    controlElem.type = 'number';
    controlElem.step = 'any';
    if (setting.hasOwnProperty('min')) {
      controlElem.min = setting.min;
    }
    if (setting.hasOwnProperty('max')) {
      controlElem.max = setting.max;
    }
  }

  controlElem.value = egen[setting.name];
  controlElem.addEventListener('input', function() {
    if (setting.name === 'mode') {
      // The EnvGen mode setter cancels/rebuilds the chain immediately; the
      // sequencer re-anchors its cursor so future transitions match the mode.
      autoGate.setMode(controlElem.value);
    } else if (setting.options) {
      egen[setting.name] = controlElem.value;
    } else {
      egen[setting.name] = parseFloat(controlElem.value);
    }
  });

  labelElem.appendChild(document.createTextNode(setting.name + ' '));
  labelElem.appendChild(controlElem);
  wrapperElem.appendChild(labelElem);
  settingsElem.appendChild(wrapperElem);
}

for (var i = 0; i < SETTINGS.length; i++) {
  addSetting(SETTINGS[i]);
}
