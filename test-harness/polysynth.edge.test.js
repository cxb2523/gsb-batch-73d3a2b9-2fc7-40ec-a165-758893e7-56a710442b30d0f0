/*
 * Extended edge-case tests for the polysynth voice lifecycle:
 *
 *  A. A creation failure at every point in the voice chain (lfo macro
 *     internals, osc, adsr macro, lowpass, final gain) rolls the macro
 *     stack back, cleans the partial nodes and restores the grid.
 *  B. noteOn/noteOff without a polysynth selection stay safe no-ops.
 *  C. Multiple distinct pitches coexist and each cleans up independently.
 *  D. A retrigger while the FIRST voice is still fully active (no noteOff)
 *     releases the old voice without clobbering the new one.
 *
 * Run: node test-harness/polysynth.edge.test.js
 */

"use strict";

var loader = require("./load-cracked");
var __ = loader.__;
var cracked = loader.cracked;
var mocks = loader.mocks;

var failures = 0;
var checks = 0;

function check(name, condition, detail) {
    checks++;
    if (condition) {
        console.log("  PASS: " + name);
    } else {
        failures++;
        console.log("  FAIL: " + name + (detail ? " -> " + detail : ""));
    }
}

function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function getSynthNode() {
    var ids = __.find("polysynth");
    if (!ids.length) { throw new Error("no polysynth found"); }
    return cracked._getNode(ids[0]);
}

function noteOn(args) {
    return __("polysynth").polysynth("noteOn", args);
}

function noteOff(args) {
    return __("polysynth").polysynth("noteOff", args);
}

function schedulingTimeForFreshOscStart() {
    __().osc({ id: "__probe_osc__" });
    var ids = __.find("#__probe_osc__");
    var wrapper = cracked._getNode(ids[0]);
    cracked.exec("start", [], ids);
    var native = wrapper.getNativeNode();
    var when = native.startCalls[native.startCalls.length - 1];
    cracked.exec("remove", [0], ids);
    return when;
}

function runTests() {
    return Promise.resolve()
        .then(testEveryThrowPoint)
        .then(testUnselectedNoop)
        .then(testMultiplePitches)
        .then(testRetriggerWhileActive);
}

/*
 * A. throw at every factory the voice chain touches.
 */
function testEveryThrowPoint() {
    var factories = [
        ["createOscillator", "osc (lfo internals + voice osc)"],
        ["createGain", "gain (lfo/adsr/voice gain)"],
        ["createBiquadFilter", "lowpass"]
    ];

    return factories.reduce(function (chain, pair) {
        return chain.then(function () {
            return runOneThrow(pair[0], pair[1]);
        });
    }, Promise.resolve());
}

function runOneThrow(factory, label) {
    console.log("\n[A] creation throw in " + label + " (" + factory + ")");
    __.reset();
    __.polysynth();
    var synth = getSynthNode();
    var ctx = mocks.getContext();
    var baselineNodes = __.find("*").length;
    var before = schedulingTimeForFreshOscStart();

    var threw = false;
    var original = ctx[factory];
    ctx[factory] = function () { throw new Error("mock " + factory + " failure"); };
    try {
        noteOn({ pitch: 70 });
    } catch (e) {
        threw = true;
    } finally {
        ctx[factory] = original;
    }

    check("noteOn threw (" + factory + ")", threw);
    check("grid restored after throw (" + factory + ")",
        schedulingTimeForFreshOscStart() === before);
    check("no active voice left (" + factory + ")",
        Object.keys(synth.getParams().settings.active_voices).length === 0);
    check("only the pre-existing nodes remain (" + factory + ")",
        __.find("*").length === baselineNodes,
        "baseline=" + baselineNodes + " actual=" + __.find("*").length);
    check("find() works normally again (no stuck macro, " + factory + ")",
        __.find("polysynth").length === 1);

    // recovery: a healthy noteOn must still work after the failure
    noteOn({ pitch: 70 });
    var id = synth.getParams().settings.active_voices[70];
    check("recovered noteOn registers a voice (" + factory + ")", !!id);
    check("recovered voice nodes are selectable (" + factory + ")",
        __.find("." + id + "_class").length >= 4);
    check("grid still correct on recovery (" + factory + ")",
        schedulingTimeForFreshOscStart() === before);
}

/*
 * B. calling noteOn/noteOff while nothing is selected must be a safe no-op
 * (the underlying each() simply iterates an empty selection).
 */
function testUnselectedNoop() {
    console.log("\n[B] noteOn/noteOff without a selection are no-ops");
    __.reset();
    __.polysynth();
    var baseline = __.find("*").length;

    var noThrow = true;
    try {
        // no __("polysynth") selection beforehand
        __.polysynth("noteOn", { pitch: 72 });
        __.polysynth("noteOff", { pitch: 72 });
    } catch (e) {
        noThrow = false;
    }
    check("unselected noteOn/noteOff do not throw", noThrow);
    check("unselected noteOn created nothing",
        __.find("*").length === baseline);
}

/*
 * C. distinct pitches live side by side and remove independently.
 */
function testMultiplePitches() {
    console.log("\n[C] multiple pitches coexist and clean up independently");
    __.reset();
    __.polysynth();
    var synth = getSynthNode();

    noteOn({ pitch: 60 });
    noteOn({ pitch: 64 });
    noteOn({ pitch: 67 });
    var voices = synth.getParams().settings.active_voices;
    check("three active voices", Object.keys(voices).length === 3);
    check("each pitch maps to a distinct instance",
        voices[60] !== voices[64] && voices[64] !== voices[67]);

    var releasedId = voices[64];
    noteOff({ pitch: 64, envelope: 0.02 });
    check("releasing one pitch leaves the other two",
        Object.keys(voices).length === 2 && !voices[64] && voices[60] && voices[67]);

    return sleep(350).then(function () {
        check("released pitch 64's nodes are gone",
            __.find("." + releasedId + "_class").length === 0);
        check("surviving pitch 60 voice intact",
            !!synth.getParams().settings.active_voices[60]);
        check("surviving pitch 67 voice intact",
            !!synth.getParams().settings.active_voices[67]);

        noteOff({ pitch: 60, envelope: 0.02 });
        noteOff({ pitch: 67, envelope: 0.02 });
        return sleep(350);
    }).then(function () {
        check("all voices cleaned up after all noteOffs",
            Object.keys(synth.getParams().settings.active_voices).length === 0);
        // stub polysynth (+ its gain) remains
        check("polysynth container still present",
            __.find("polysynth").length === 1);
    });
}

/*
 * D. retrigger a pitch whose FIRST voice is still active (no noteOff).
 * noteOn must release the old voice itself and the old timeout must not
 * remove the new voice.
 */
function testRetriggerWhileActive() {
    console.log("\n[D] retrigger while the previous voice is still active");
    __.reset();
    __.polysynth();
    var synth = getSynthNode();
    var pitch = 74;

    noteOn({ pitch: pitch });
    var firstId = synth.getParams().settings.active_voices[pitch];
    check("first voice active", !!firstId);

    // immediate retrigger, no noteOff in between
    noteOn({ pitch: pitch });
    var secondId = synth.getParams().settings.active_voices[pitch];
    check("retrigger replaced the active instance",
        !!secondId && secondId !== firstId);
    check("active_voices holds exactly one entry for the pitch",
        Object.keys(synth.getParams().settings.active_voices).length === 1);
    check("old voice already detached from active_voices",
        synth.getParams().settings.active_voices[pitch] === secondId);

    return sleep(700).then(function () {
        check("old voice removed by its release timeout",
            __.find("." + firstId + "_class").length === 0);
        check("new voice still present and selectable",
            __.find("." + secondId + "_class").length >= 4);
        check("active_voices still references the new instance only",
            synth.getParams().settings.active_voices[pitch] === secondId &&
            Object.keys(synth.getParams().settings.active_voices).length === 1);
    });
}

runTests().then(function () {
    console.log("\n" + checks + " checks, " + failures + " failures");
    if (failures) {
        process.exitCode = 1;
    }
});
