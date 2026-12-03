/*
 * Minimal browser / Web Audio mocks so the cracked library can be loaded
 * and exercised under Node without a real AudioContext. The mocks record
 * scheduling calls (start/stop/setValueAtTime/ramp...) with the exact time
 * argument supplied, which lets the tests assert which time base
 * (currentTime vs. loop grid time) each call used.
 */

"use strict";

var currentTime = 1.5; // arbitrary non-zero audio clock start

function makeAudioParam(name) {
    var p = {
        name: name,
        value: 0,
        calls: [],
        setValueAtTime: function (v, t) {
            p.value = v;
            p.calls.push(["setValueAtTime", v, t]);
        },
        linearRampToValueAtTime: function (v, t) {
            p.calls.push(["linearRamp", v, t]);
        },
        exponentialRampToValueAtTime: function (v, t) {
            p.calls.push(["expRamp", v, t]);
        },
        cancelScheduledValues: function (t) {
            p.calls.push(["cancel", t]);
        },
        connect: function () {}
    };
    return p;
}

function makeNode(type) {
    var node = {
        constructor: { name: "AudioNode" },
        type: type,
        uuid: null,
        start: function (when) {
            node.startCalls.push(when);
        },
        stop: function (when) {
            node.stopCalls.push(when);
        },
        connect: function () {},
        disconnect: function () {},
        startCalls: [],
        stopCalls: []
    };
    if (type === "osc") {
        node.frequency = makeAudioParam("frequency");
        node.detune = makeAudioParam("detune");
    } else if (type === "gain") {
        node.gain = makeAudioParam("gain");
    } else if (type === "biquadFilter") {
        node.frequency = makeAudioParam("frequency");
        node.Q = makeAudioParam("Q");
        node.gain = makeAudioParam("gain");
    } else if (type === "delay") {
        node.delayTime = makeAudioParam("delayTime");
    }
    return node;
}

function MockAudioContext() {
    this.currentTime = currentTime;
    this.state = "running";
    this.destination = makeNode("destination");
    this.destination.maxChannelCount = 2;
    this.sampleRate = 44100;

    this.createGain = function () { return makeNode("gain"); };
    this.createOscillator = function () { return makeNode("osc"); };
    this.createBiquadFilter = function () { return makeNode("biquadFilter"); };
    this.createDelay = function () { return makeNode("delay"); };
    this.createScriptProcessor = function () { return makeNode("script"); };
    this.createWaveShaper = function () {
        var n = makeNode("waveshaper");
        n.curve = null;
        return n;
    };
    this.createDynamicsCompressor = function () {
        var n = makeNode("compressor");
        n.threshold = makeAudioParam("threshold");
        n.knee = makeAudioParam("knee");
        n.ratio = makeAudioParam("ratio");
        n.attack = makeAudioParam("attack");
        n.release = makeAudioParam("release");
        return n;
    };
    this.createChannelMerger = function () { return makeNode("channelMerger"); };
    this.createChannelSplitter = function () { return makeNode("channelSplitter"); };
    this.createStereoPanner = function () {
        var n = makeNode("stereoPanner");
        n.pan = makeAudioParam("pan");
        return n;
    };
    this.createBufferSource = function () {
        var n = makeNode("buffer");
        n.buffer = null;
        n.playbackRate = makeAudioParam("playbackRate");
        n.loopStart = 0;
        n.loopEnd = 0;
        return n;
    };
    this.createConvolver = function () {
        var n = makeNode("convolver");
        n.buffer = null;
        return n;
    };
    this.createBuffer = function (channels, frames) {
        return {
            numberOfChannels: channels,
            length: frames,
            getChannelData: function () { return new Float32Array(frames); }
        };
    };
    this.decodeAudioData = function (buf, ok) { if (ok) { ok(null); } };
    this.resume = function () {
        return { then: function (fn) { fn(); } };
    };
}

global.window = global;
global.AudioContext = MockAudioContext;
global.console = console;
global.location = { href: "http://localhost/" };
// Node 24 already defines a read-only global navigator
if (typeof global.navigator === "undefined") {
    global.navigator = {};
}

// the single live context intro.js constructs; tests use this to spy on
// factory failures and to read the audio clock
var liveContext = null;
var RealAudioContext = MockAudioContext;
global.AudioContext = function () {
    liveContext = new RealAudioContext();
    return liveContext;
};
global.AudioContext.prototype = RealAudioContext.prototype;

// loop()'s worker is only created on loop("start"); the tests don't start it,
// but provide inert mocks anyway so nothing crashes if they do.
global.Blob = function (parts) { this.parts = parts; };
global.URL = global.URL || {};
global.URL.createObjectURL = function () { return "blob:mock"; };
global.Worker = function () {
    return {
        postMessage: function () {},
        onmessage: null
    };
};

module.exports = {
    MockAudioContext: MockAudioContext,
    makeNode: makeNode,
    advanceTime: function (seconds) { currentTime += seconds; },
    getTime: function () { return currentTime; },
    getContext: function () { return liveContext; }
};
